import { z } from "zod";
import type { InvoiceStatus, Prisma } from "@/records/db/client";
import { prisma } from "@/records/lib/prisma";
import { getSiteUrl } from "@/records/lib/site-url";
import { getProviderPlanAccess } from "@/records/lib/tier/provider-access";
import { hasProviderPlanFeature } from "@/records/lib/tier/features";
import type { McpContext } from "@/records/lib/mcp/auth";
import {
  decodeCursor,
  encodeCursor,
  MCP_PAGE_SIZE_MAX,
  mcpError,
  mcpSuccess,
} from "@/records/lib/mcp/respond";
import { planDoesNotInclude } from "@/records/lib/mcp/write-support";

export const listInvoicesInputSchema = {
  status: z
    .enum(["draft", "sent", "viewed", "paid", "overdue", "cancelled"])
    .optional()
    .describe(
      "Filter by invoice status. `overdue` also matches sent or viewed invoices whose due date has passed.",
    ),
  from: z
    .string()
    .datetime()
    .optional()
    .describe("ISO start datetime. When set, only invoices with createdAt >= from are returned."),
  to: z
    .string()
    .datetime()
    .optional()
    .describe(
      "ISO end datetime. When set, only invoices with createdAt <= to are returned. Must be >= from when both are set.",
    ),
  dueFrom: z
    .string()
    .datetime()
    .optional()
    .describe(
      "ISO start datetime for due date. When set (alone or with dueTo), only invoices with a non-null dueAt >= dueFrom are returned.",
    ),
  dueTo: z
    .string()
    .datetime()
    .optional()
    .describe(
      "ISO end datetime for due date. When set (alone or with dueFrom), only invoices with a non-null dueAt <= dueTo are returned. Must be >= dueFrom when both are set.",
    ),
  sort: z
    .enum(["created_desc", "due_asc", "actionable"])
    .optional()
    .describe(
      "Sort order. Default `actionable` lists unpaid invoices first (soonest due first), then paid and cancelled ones. Use `due_asc` for due-date order across all invoices, or `created_desc` for newest-created first.",
    ),
  cursor: z
    .string()
    .optional()
    .describe("Opaque pagination cursor from a previous list_invoices response."),
  limit: z
    .number()
    .int()
    .min(1)
    .max(MCP_PAGE_SIZE_MAX)
    .optional()
    .describe(`Page size (max ${MCP_PAGE_SIZE_MAX}).`),
};

type ListInvoicesArgs = {
  status?: string;
  from?: string;
  to?: string;
  dueFrom?: string;
  dueTo?: string;
  sort?: "created_desc" | "due_asc" | "actionable";
  cursor?: string;
  limit?: number;
};

function parseOptionalDate(value: string | undefined): Date | null | "invalid" {
  if (value === undefined) return null;
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return "invalid";
  return d;
}

function isOverdueInvoice(status: string, dueAt: Date | null, now: Date): boolean {
  if (status === "overdue") return true;
  if ((status === "sent" || status === "viewed") && dueAt !== null && dueAt < now) {
    return true;
  }
  return false;
}

const OPEN_STATUSES = ["draft", "sent", "viewed", "overdue"] as const;
const CLOSED_STATUSES = ["paid", "cancelled"] as const;

/**
 * Most overdue invoices keep status sent or viewed; "overdue" is a derived
 * state (see isOverdueInvoice), so filtering on the column alone misses them.
 */
function statusWhere(status: string | undefined, now: Date): Prisma.InvoiceWhereInput {
  if (!status) return {};
  if (status === "overdue") {
    return {
      OR: [{ status: "overdue" }, { status: { in: ["sent", "viewed"] }, dueAt: { lt: now } }],
    };
  }
  return { status: status as InvoiceStatus };
}

function orderByForSort(
  sort: "created_desc" | "due_asc" | "actionable",
): { createdAt: "desc" } | Array<{ dueAt: "asc" } | { createdAt: "desc" }> {
  if (sort === "created_desc") {
    return { createdAt: "desc" };
  }
  // actionable (default) and due_asc: soonest due first; null dueAt sorts last in Postgres ASC
  return [{ dueAt: "asc" }, { createdAt: "desc" }];
}

export async function listInvoices(ctx: McpContext, args: ListInvoicesArgs) {
  const access = await getProviderPlanAccess(ctx.userId);
  if (!hasProviderPlanFeature(access, "invoices")) {
    return planDoesNotInclude("Invoices");
  }

  const from = parseOptionalDate(args.from);
  const to = parseOptionalDate(args.to);
  if (from === "invalid" || to === "invalid") {
    return mcpError(
      "Invalid from/to datetime. Use ISO-8601 strings, for example 2026-07-15T00:00:00.000Z.",
    );
  }
  if (from && to && to < from) {
    return mcpError("`to` must be after `from`.");
  }

  const dueFrom = parseOptionalDate(args.dueFrom);
  const dueTo = parseOptionalDate(args.dueTo);
  if (dueFrom === "invalid" || dueTo === "invalid") {
    return mcpError(
      "Invalid dueFrom/dueTo datetime. Use ISO-8601 strings, for example 2026-07-15T00:00:00.000Z.",
    );
  }
  if (dueFrom && dueTo && dueTo < dueFrom) {
    return mcpError("`dueTo` must be after `dueFrom`.");
  }

  const sort = args.sort ?? "actionable";
  const limit = args.limit ?? MCP_PAGE_SIZE_MAX;
  const offset = decodeCursor(args.cursor);
  const now = new Date();

  const where = {
    providerProfileId: ctx.providerProfileId,
    ...statusWhere(args.status, now),
    ...(from || to
      ? {
          createdAt: {
            ...(from ? { gte: from } : {}),
            ...(to ? { lte: to } : {}),
          },
        }
      : {}),
    ...(dueFrom || dueTo
      ? {
          dueAt: {
            ...(dueFrom ? { gte: dueFrom } : {}),
            ...(dueTo ? { lte: dueTo } : {}),
            not: null,
          },
        }
      : {}),
  };

  const select = {
    id: true,
    invoiceNumber: true,
    customerName: true,
    status: true,
    totalCents: true,
    token: true,
    dueAt: true,
    paidAt: true,
    sentAt: true,
    createdAt: true,
  } as const;

  let total: number;
  let rows: Awaited<ReturnType<typeof prisma.invoice.findMany<{ select: typeof select }>>>;
  if (sort === "actionable" && !args.status) {
    // Unpaid invoices first (soonest due first), then paid and cancelled ones,
    // paged across both groups as one list.
    const openWhere = { ...where, status: { in: [...OPEN_STATUSES] } };
    const closedWhere = { ...where, status: { in: [...CLOSED_STATUSES] } };
    const [openTotal, closedTotal] = await Promise.all([
      prisma.invoice.count({ where: openWhere }),
      prisma.invoice.count({ where: closedWhere }),
    ]);
    total = openTotal + closedTotal;
    const openRows =
      offset < openTotal
        ? await prisma.invoice.findMany({
            where: openWhere,
            orderBy: orderByForSort(sort),
            skip: offset,
            take: limit,
            select,
          })
        : [];
    const remaining = limit - openRows.length;
    const closedRows =
      remaining > 0
        ? await prisma.invoice.findMany({
            where: closedWhere,
            orderBy: orderByForSort(sort),
            skip: Math.max(0, offset - openTotal),
            take: remaining,
            select,
          })
        : [];
    rows = [...openRows, ...closedRows];
  } else {
    [total, rows] = await Promise.all([
      prisma.invoice.count({ where }),
      prisma.invoice.findMany({
        where,
        orderBy: orderByForSort(sort),
        skip: offset,
        take: limit,
        select,
      }),
    ]);
  }

  const site = getSiteUrl();
  const invoices = rows.map((inv) => ({
    id: inv.id,
    invoiceNumber: inv.invoiceNumber,
    customerName: inv.customerName,
    status: inv.status,
    totalCents: inv.totalCents,
    publicUrl: `${site}/invoices/${inv.token}?preview=1`,
    customerLink: `${site}/invoices/${inv.token}`,
    dueAt: inv.dueAt?.toISOString() ?? null,
    paidAt: inv.paidAt?.toISOString() ?? null,
    sentAt: inv.sentAt?.toISOString() ?? null,
    createdAt: inv.createdAt.toISOString(),
    isOverdue: isOverdueInvoice(inv.status, inv.dueAt, now),
  }));

  const nextOffset = offset + invoices.length;
  const nextCursor = nextOffset < total ? encodeCursor(nextOffset) : null;

  return mcpSuccess({
    summary:
      total === 0
        ? args.status
          ? `No invoices with status "${args.status}". Try list_invoices without a status filter.`
          : "No invoices found for this business."
        : `Showing ${invoices.length} of ${total} invoice${total === 1 ? "" : "s"}.`,
    invoices,
    total,
    nextCursor,
  });
}
