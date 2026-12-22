import { z } from "zod";
import { loadAttention } from "@/records/lib/attention/load-attention";
import { getSiteUrl } from "@/records/lib/site-url";
import type { McpContext } from "@/records/lib/mcp/auth";
import { MCP_PAGE_SIZE_MAX, mcpSuccess } from "@/records/lib/mcp/respond";

export const listNeedsYouInputSchema = {
  limit: z
    .number()
    .int()
    .min(1)
    .max(MCP_PAGE_SIZE_MAX)
    .optional()
    .describe(`How many items to return, most urgent first (max ${MCP_PAGE_SIZE_MAX}).`),
};

function absoluteHref(site: string, href: string): string {
  return /^https?:\/\//i.test(href) ? href : `${site}${href.startsWith("/") ? "" : "/"}${href}`;
}

/** The provider's Needs You queue, ranked the same way as the dashboard. */
export async function listNeedsYou(ctx: McpContext, args: { limit?: number }) {
  const attention = await loadAttention(ctx.providerProfileId);
  const limit = args.limit ?? MCP_PAGE_SIZE_MAX;
  const site = getSiteUrl();

  const items = attention.tasks.slice(0, limit).map((item) => ({
    id: item.id,
    title: item.title,
    preview: item.preview,
    reason: item.reason,
    action: item.action,
    source: item.source,
    entityKind: item.entityKind,
    entityId: item.entityId,
    amountCents: item.amountCents,
    createdAt: item.createdAt,
    isRecommended: item.id === attention.recommendedItemId,
    vinnyCanHelp: item.vinny ? item.vinny.quickAction : null,
    dashboardUrl: absoluteHref(site, item.href),
  }));

  const total = attention.unresolvedCount;
  return mcpSuccess({
    summary:
      total === 0
        ? "Nothing needs the provider right now."
        : `${total} item${total === 1 ? "" : "s"} need${total === 1 ? "s" : ""} the provider. ${attention.reason ?? ""}`.trim(),
    items,
    total,
    recommendedItemId: attention.recommendedItemId,
    ...(attention.commsAvailable
      ? {}
      : {
          note: "Customer message tasks could not be loaded right now; quotes, invoices and jobs are still listed.",
        }),
  });
}
