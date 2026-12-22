import { createTool } from "@inngest/agent-kit";
import { z } from "zod";

import { requireCtx } from "@/lib/context";
import type { QuoteRow } from "@/lib/provider/provider-data";
import * as providerData from "@/lib/provider/provider-data";
import { buildQuoteListCard } from "@/lib/tools/shared/list-cards";
import { loadCardLanguage } from "@/lib/tools/shared/card-copy";
import { toolResultWithUi, type ToolHandlerResult } from "@/lib/tools/shared/tool-ui-output";

const STATUS_VALUES = [
  "draft", "sent", "viewed", "accepted", "declined", "expired", "withdrawn",
] as const;

function relativeAge(d: Date): string {
  const diffMs = Date.now() - d.getTime();
  const diffDays = Math.floor(diffMs / (1000 * 60 * 60 * 24));
  if (diffDays === 0) return "today";
  if (diffDays === 1) return "yesterday";
  return `${diffDays}d ago`;
}

function formatQuote(q: QuoteRow): string {
  const total = `$${(q.totalCents / 100).toLocaleString("en-US", { minimumFractionDigits: 0, maximumFractionDigits: 0 })}`;
  const sentLabel = q.sentAt ? `, sent ${relativeAge(q.sentAt)}` : "";
  const viewedLabel = q.viewedAt ? ` - viewed` : "";
  const emailLabel = q.customerEmail ? ` - ${q.customerEmail}` : "";
  // Include token so Claude can pass it directly to set_quote_scheduling
  // without asking the provider to look it up.
  return `${q.customerName}${emailLabel} - ${total} - ${q.status}${sentLabel}${viewedLabel} [token: ${q.token}]`;
}

export const listRecentQuotes = createTool({
  name: "list_recent_quotes",
  description:
    "List the provider's most recent quotes with status, total, and age. " +
    "Each result includes a token in [token: ...] format - pass that token directly to " +
    "set_quote_scheduling when the provider asks to add a booking link. " +
    "Valid status values for filtering: draft, sent, viewed, accepted, declined, expired, withdrawn. " +
    "For 'open' or 'pending' quotes, omit status so all quotes are shown - " +
    "the summary will make it clear which are still active. " +
    "Use when the provider asks about quotes, estimates, or pending work.",
  parameters: z.object({
    limit: z
      .number()
      .int()
      .min(1)
      .max(20)
      .default(5)
      .describe("Number of quotes to return (1-20)"),
    status: z
      .enum(STATUS_VALUES)
      .optional()
      .describe("Filter to a single status; omit for all"),
  }),
  handler: async ({ limit, status }, _opts): Promise<ToolHandlerResult> => {
    const ctx = requireCtx();
    // Guard: if Claude passes a natural-language value like "open" that isn't
    // a valid enum member, treat it as no filter so we return all quotes.
    const resolvedStatus = STATUS_VALUES.includes(status as typeof STATUS_VALUES[number])
      ? (status as typeof STATUS_VALUES[number])
      : undefined;
    const statusFilter = resolvedStatus ? [resolvedStatus] : undefined;
    const quotes = await providerData.listRecentQuotes(
      ctx.tenantId,
      limit,
      statusFilter,
    );

    if (quotes.length === 0) {
      return resolvedStatus
        ? `No ${resolvedStatus} quotes on file.`
        : "No quotes on file yet.";
    }

    // Build a status summary.
    const counts: Record<string, number> = {};
    for (const q of quotes) {
      counts[q.status] = (counts[q.status] ?? 0) + 1;
    }
    const countStr = Object.entries(counts)
      .map(([s, n]) => `${n} ${s}`)
      .join(", ");

    const header = `Showing ${quotes.length} quote${quotes.length === 1 ? "" : "s"} (${countStr}):`;
    const lines = quotes.map((q) => formatQuote(q));
    return toolResultWithUi(
      [header, ...lines].join("\n"),
      await listCard(ctx.tenantId, ctx.conversationId, quotes, statusFilter, resolvedStatus),
    );
  },
});

/** The list card with the real total for "See all". Fail-soft: no card on a count error. */
async function listCard(
  tenantId: string,
  conversationId: string,
  rows: Parameters<typeof buildQuoteListCard>[0],
  statusFilter: string[] | undefined,
  resolvedStatus: string | undefined,
) {
  try {
    const [totalCount, language] = await Promise.all([
      providerData.countQuotes(tenantId, statusFilter),
      loadCardLanguage(tenantId, conversationId),
    ]);
    return buildQuoteListCard(rows, { totalCount, statusFilter: resolvedStatus, language });
  } catch {
    return null;
  }
}
