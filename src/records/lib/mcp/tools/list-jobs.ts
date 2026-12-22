import { z } from "zod";
import { prisma } from "@/records/lib/prisma";
import type { McpContext } from "@/records/lib/mcp/auth";
import { providerInstantToWallClock } from "@/records/lib/calendar/wall-clock";
import { resolveProviderTimeZone } from "@/records/lib/service-agreements/timezone";
import { formatMcpAddress, formatMcpCustomerName, formatMcpJobTime } from "@/records/lib/mcp/format";
import {
  decodeCursor,
  encodeCursor,
  MCP_PAGE_SIZE_MAX,
  mcpError,
  mcpSuccess,
} from "@/records/lib/mcp/respond";

export const listJobsInputSchema = {
  from: z.string().datetime().optional().describe("ISO start datetime. Defaults to now."),
  to: z
    .string()
    .datetime()
    .optional()
    .describe("ISO end datetime. Defaults to 14 days from start."),
  status: z
    .enum([
      "quote",
      "requested",
      "accepted",
      "escrow_funded",
      "in_progress",
      "completed",
      "confirmed",
      "paid_out",
      "disputed",
      "cancelled",
    ])
    .optional()
    .describe("Optional booking status filter."),
  cursor: z
    .string()
    .optional()
    .describe("Opaque pagination cursor from a previous list_jobs response."),
  limit: z
    .number()
    .int()
    .min(1)
    .max(MCP_PAGE_SIZE_MAX)
    .optional()
    .describe(`Page size (max ${MCP_PAGE_SIZE_MAX}).`),
};

export async function listJobs(
  ctx: McpContext,
  args: {
    from?: string;
    to?: string;
    status?: string;
    cursor?: string;
    limit?: number;
  },
) {
  const now = new Date();
  const from = args.from ? new Date(args.from) : now;
  const to = args.to ? new Date(args.to) : new Date(from.getTime() + 14 * 24 * 60 * 60 * 1000);

  if (Number.isNaN(from.getTime()) || Number.isNaN(to.getTime())) {
    return mcpError(
      "Invalid from/to datetime. Use ISO-8601 strings, for example 2026-07-15T00:00:00.000Z.",
    );
  }
  if (to < from) {
    return mcpError("`to` must be after `from`.");
  }

  const limit = args.limit ?? MCP_PAGE_SIZE_MAX;
  const offset = decodeCursor(args.cursor);

  // scheduledAt holds wall-clock digits in the provider's zone; compare like for like.
  const where = {
    providerProfileId: ctx.providerProfileId,
    scheduledAt: {
      gte: providerInstantToWallClock(from, ctx.timezone),
      lte: providerInstantToWallClock(to, ctx.timezone),
    },
    ...(args.status ? { status: args.status as never } : {}),
  };

  const [total, rows] = await Promise.all([
    prisma.booking.count({ where }),
    prisma.booking.findMany({
      where,
      orderBy: { scheduledAt: "asc" },
      skip: offset,
      take: limit,
      select: {
        id: true,
        status: true,
        scheduledAt: true,
        customerName: true,
        addressLine1: true,
        city: true,
        state: true,
        zip: true,
        customerProfile: {
          select: { user: { select: { firstName: true, lastName: true } } },
        },
        serviceOffering: {
          select: { serviceCategory: { select: { name: true } } },
        },
        conversation: {
          select: { lead: { select: { homeownerName: true } } },
        },
      },
    }),
  ]);

  const jobs = rows.map((b) => ({
    id: b.id,
    status: b.status,
    ...formatMcpJobTime(b.scheduledAt, ctx.timezone),
    customerName: formatMcpCustomerName({
      profileFirst: b.customerProfile?.user.firstName,
      profileLast: b.customerProfile?.user.lastName,
      customerName: b.customerName,
      leadName: b.conversation?.lead?.homeownerName,
    }),
    service: b.serviceOffering?.serviceCategory?.name ?? "Job",
    address: formatMcpAddress({
      addressLine1: b.addressLine1,
      city: b.city,
      state: b.state,
      zip: b.zip,
    }),
  }));

  const nextOffset = offset + jobs.length;
  const nextCursor = nextOffset < total ? encodeCursor(nextOffset) : null;

  return mcpSuccess({
    summary:
      total === 0
        ? `No jobs found between ${from.toISOString().slice(0, 10)} and ${to.toISOString().slice(0, 10)}.`
        : `Showing ${jobs.length} of ${total} jobs (${from.toISOString().slice(0, 10)} to ${to.toISOString().slice(0, 10)}).`,
    timezone: resolveProviderTimeZone(ctx.timezone),
    jobs,
    total,
    nextCursor,
  });
}
