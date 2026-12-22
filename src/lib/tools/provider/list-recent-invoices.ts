import { createTool } from "@inngest/agent-kit";
import { z } from "zod";

import { requireCtx } from "@/lib/context";
import { describeInvoiceRefund, invoiceRefundState } from "@/lib/provider/invoice-refund";
import type { InvoiceRow } from "@/lib/provider/provider-data";
import * as providerData from "@/lib/provider/provider-data";
import { getProviderTimezone } from "@/lib/scheduling/timezone";
import { buildInvoiceListCard } from "@/lib/tools/shared/list-cards";
import { loadCardLanguage } from "@/lib/tools/shared/card-copy";
import { toolResultWithUi, type ToolHandlerResult } from "@/lib/tools/shared/tool-ui-output";

const STATUS_VALUES = [
  "draft", "sent", "viewed", "paid", "overdue", "cancelled",
] as const;

function relativeAge(d: Date): string {
  const diffMs = Date.now() - d.getTime();
  const diffDays = Math.floor(diffMs / (1000 * 60 * 60 * 24));
  if (diffDays === 0) return "today";
  if (diffDays === 1) return "1d ago";
  return `${diffDays}d ago`;
}

export function formatInvoice(inv: InvoiceRow, timeZone = "UTC"): string {
  const total = `$${(inv.totalCents / 100).toLocaleString("en-US", { minimumFractionDigits: 0, maximumFractionDigits: 0 })}`;
  const ageLabel = inv.paidAt
    ? ` - paid ${relativeAge(inv.paidAt)}`
    : inv.sentAt
    ? ` - sent ${relativeAge(inv.sentAt)}`
    : "";
  // The status stays "paid" after a refund, so say it on the line.
  // Refund day in the owner's zone: an evening refund in the US is the next day in UTC.
  const refund = describeInvoiceRefund(inv, timeZone);
  const refundLabel = refund ? ` - ${refund}` : "";
  return `${inv.invoiceNumber} - ${inv.customerName} - ${total} - ${inv.status}${ageLabel}${refundLabel}`;
}

export const listRecentInvoices = createTool({
  name: "list_recent_invoices",
  description:
    "List the provider's most recent invoices with status, total, and age. " +
    "The summary line shows how many are paid vs outstanding. " +
    "Valid status values for filtering: draft, sent, viewed, paid, overdue, cancelled. " +
    "For 'unpaid' or 'outstanding' invoices, omit status so all invoices are shown - " +
    "the summary will surface what's outstanding. " +
    "Each line says when an invoice was refunded (in full or part, with the amount and date); " +
    "a refunded invoice keeps status paid. " +
    "Use when the provider asks about invoices, unpaid work, collections, or whether an invoice was refunded.",
  parameters: z.object({
    limit: z
      .number()
      .int()
      .min(1)
      .max(20)
      .default(5)
      .describe("Number of invoices to return (1-20)"),
    status: z
      .enum(STATUS_VALUES)
      .optional()
      .describe("Filter to a single status; omit for all"),
  }),
  handler: async ({ limit, status }, _opts): Promise<ToolHandlerResult> => {
    const ctx = requireCtx();
    // Guard: if Claude passes a natural-language value like "unpaid" that isn't
    // a valid enum member, treat it as no filter so we return all invoices.
    const resolvedStatus = STATUS_VALUES.includes(status as typeof STATUS_VALUES[number])
      ? (status as typeof STATUS_VALUES[number])
      : undefined;
    const statusFilter = resolvedStatus ? [resolvedStatus] : undefined;
    const invoices = await providerData.listRecentInvoices(
      ctx.tenantId,
      limit,
      statusFilter,
    );

    if (invoices.length === 0) {
      return resolvedStatus
        ? `No ${resolvedStatus} invoices on file.`
        : "No invoices on file yet.";
    }

    const refundedCount = invoices.filter((i) => invoiceRefundState(i) === "full").length;
    const paidCount =
      invoices.filter((i) => i.status === "paid").length - refundedCount;
    const outstandingCount = invoices.filter(
      (i) => i.status === "sent" || i.status === "viewed" || i.status === "overdue",
    ).length;

    const parts: string[] = [];
    if (paidCount > 0) parts.push(`${paidCount} paid`);
    if (outstandingCount > 0) parts.push(`${outstandingCount} outstanding`);
    if (refundedCount > 0) parts.push(`${refundedCount} refunded`);
    const summary = parts.length > 0 ? ` (${parts.join(", ")})` : "";

    const header = `${invoices.length} invoice${invoices.length === 1 ? "" : "s"}${summary}:`;
    const timeZone = invoices.some((i) => (i.refundedCents ?? 0) > 0)
      ? await getProviderTimezone(ctx.tenantId).catch(() => "UTC")
      : "UTC";
    const lines = invoices.map((inv) => formatInvoice(inv, timeZone));
    return toolResultWithUi(
      [header, ...lines].join("\n"),
      await listCard(ctx.tenantId, ctx.conversationId, invoices, statusFilter, resolvedStatus),
    );
  },
});

/** The list card with the real total for "See all". Fail-soft: no card on a count error. */
async function listCard(
  tenantId: string,
  conversationId: string,
  rows: Parameters<typeof buildInvoiceListCard>[0],
  statusFilter: string[] | undefined,
  resolvedStatus: string | undefined,
) {
  try {
    const [totalCount, language] = await Promise.all([
      providerData.countInvoices(tenantId, statusFilter),
      loadCardLanguage(tenantId, conversationId),
    ]);
    return buildInvoiceListCard(rows, { totalCount, statusFilter: resolvedStatus, language });
  } catch {
    return null;
  }
}
