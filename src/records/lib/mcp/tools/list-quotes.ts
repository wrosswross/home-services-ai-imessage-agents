import { z } from "zod";
import { prisma } from "@/records/lib/prisma";
import { getSiteUrl } from "@/records/lib/site-url";
import { getProviderPlanAccess } from "@/records/lib/tier/provider-access";
import { hasProviderPlanFeature } from "@/records/lib/tier/features";
import type { McpContext } from "@/records/lib/mcp/auth";
import { decodeCursor, encodeCursor, MCP_PAGE_SIZE_MAX, mcpSuccess } from "@/records/lib/mcp/respond";
import { planDoesNotInclude } from "@/records/lib/mcp/write-support";

export const listQuotesInputSchema = {
  status: z
    .enum(["draft", "sent", "viewed", "accepted", "declined", "expired"])
    .optional()
    .describe("Filter by quote status."),
  cursor: z
    .string()
    .optional()
    .describe("Opaque pagination cursor from a previous list_quotes response."),
  limit: z
    .number()
    .int()
    .min(1)
    .max(MCP_PAGE_SIZE_MAX)
    .optional()
    .describe(`Page size (max ${MCP_PAGE_SIZE_MAX}).`),
};

export async function listQuotes(
  ctx: McpContext,
  args: { status?: string; cursor?: string; limit?: number },
) {
  const access = await getProviderPlanAccess(ctx.userId);
  if (!hasProviderPlanFeature(access, "quotes")) {
    return planDoesNotInclude("Quotes");
  }

  const limit = args.limit ?? MCP_PAGE_SIZE_MAX;
  const offset = decodeCursor(args.cursor);

  const where = {
    providerProfileId: ctx.providerProfileId,
    ...(args.status ? { status: args.status as never } : {}),
  };

  const [total, rows] = await Promise.all([
    prisma.quote.count({ where }),
    prisma.quote.findMany({
      where,
      orderBy: { createdAt: "desc" },
      skip: offset,
      take: limit,
      select: {
        id: true,
        customerName: true,
        status: true,
        totalCents: true,
        token: true,
        validUntil: true,
        sentAt: true,
        viewedAt: true,
        createdAt: true,
      },
    }),
  ]);

  const site = getSiteUrl();
  const quotes = rows.map((q) => ({
    id: q.id,
    customerName: q.customerName,
    status: q.status,
    totalCents: q.totalCents,
    publicUrl: `${site}/quotes/${q.token}?preview=1`,
    customerLink: `${site}/quotes/${q.token}`,
    validUntil: q.validUntil?.toISOString() ?? null,
    sentAt: q.sentAt?.toISOString() ?? null,
    viewedAt: q.viewedAt?.toISOString() ?? null,
    createdAt: q.createdAt.toISOString(),
  }));

  const nextOffset = offset + quotes.length;
  const nextCursor = nextOffset < total ? encodeCursor(nextOffset) : null;

  return mcpSuccess({
    summary:
      total === 0
        ? args.status
          ? `No quotes with status "${args.status}". Try list_quotes without a status filter.`
          : "No quotes found for this business."
        : `Showing ${quotes.length} of ${total} quote${total === 1 ? "" : "s"}.`,
    quotes,
    total,
    nextCursor,
  });
}
