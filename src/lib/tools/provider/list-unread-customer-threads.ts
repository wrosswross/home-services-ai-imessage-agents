import { createTool } from "@inngest/agent-kit";
import { z } from "zod";

import { requireCtx } from "@/lib/context";
import { listUnreadCustomerThreads, type UnreadCustomerThread } from "@/lib/inbox/briefing";
import { cameInClause } from "@/lib/inbox/needs-you-dates";
import { getProviderTimezone } from "@/lib/scheduling/timezone";

/** One line per thread, with the date of the customer's last text. */
export function formatUnreadThreadLine(
  t: UnreadCustomerThread,
  index: number,
  timezone: string,
  now: Date,
): string {
  const address = t.addressSnippet ? ` at ${t.addressSnippet}` : "";
  const texted = cameInClause(t.lastInboundAt, timezone, now).replace(", came in ", ", last texted ");
  return `${index + 1}. ${t.contactName}${address} (${t.channel})${texted}, conversationId=${t.conversationId}: "${t.preview}"`;
}

export const listUnreadCustomerThreadsTool = createTool({
  name: "list_unread_customer_threads",
  description:
    "List customer conversations from the last 14 days where the latest activity is an inbound message " +
    "the provider has not answered, each with the date of the customer's last text. " +
    "Call when they ask who texted that they have not answered. " +
    "Not the day's book, not a morning rundown, not decisions waiting on them.",
  parameters: z.object({
    limit: z
      .number()
      .int()
      .min(1)
      .max(20)
      .optional()
      .describe("Max threads to return (default 10)"),
  }),
  handler: async (input, _opts): Promise<string> => {
    const ctx = requireCtx();
    const now = new Date();
    const [threads, timezone] = await Promise.all([
      listUnreadCustomerThreads(ctx.tenantId, input.limit ?? 10, now),
      getProviderTimezone(ctx.tenantId),
    ]);

    if (threads.length === 0) {
      return "No unread customer threads.";
    }

    const lines = threads.map((t, i) => formatUnreadThreadLine(t, i, timezone, now));
    return `Unread customer threads (${threads.length}):\n${lines.join("\n")}`;
  },
});
