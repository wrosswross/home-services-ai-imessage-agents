import { createTool } from "@inngest/agent-kit";
import { z } from "zod";

import { requireCtx } from "@/lib/context";
import {
  buildCustomerSummaryCard,
  checkInStatus,
  loadCustomerSummaryInput,
  summarizeCustomers,
} from "@/lib/provider/customer-summary";
import { getProviderTimezone } from "@/lib/scheduling/timezone";
import { instantToWallClock } from "@/lib/scheduling/wall-clock";
import { loadCardLanguage } from "@/lib/tools/shared/card-copy";
import { formatToolFailed } from "@/lib/tools/shared/format-tool-result";
import { toolResultWithUi, type ToolHandlerResult } from "@/lib/tools/shared/tool-ui-output";

export const getCustomerSummary = createTool({
  name: "get_customer_summary",
  description:
    "How the provider's customers are doing: how many are active (a visit in the last 90 days " +
    "or one booked) and new this month, then who is worth a check-in, ranked: regulars overdue " +
    "for their usual visit, customers with an unpaid balance, and new customers with a first " +
    "visit coming. Call for 'how are my customers doing', 'who should I check in with', " +
    "'who haven't I seen in a while'. Not for one named customer (use lookup_customer).",
  parameters: z.object({}),
  handler: async (_input, _opts): Promise<ToolHandlerResult> => {
    const ctx = requireCtx();
    try {
      const [timezone, language] = await Promise.all([
        getProviderTimezone(ctx.tenantId),
        loadCardLanguage(ctx.tenantId, ctx.conversationId),
      ]);
      const wallNow = instantToWallClock(new Date(), timezone);
      const { customers, owed } = await loadCustomerSummaryInput(ctx.tenantId, wallNow);
      const summary = summarizeCustomers(customers, owed, wallNow);
      const lines = [
        `${summary.activeCount} active customers, ${summary.newThisMonth} new this month.`,
        summary.checkIns.length === 0
          ? "No one needs a check-in right now."
          : `${summary.checkIns.length} worth a check-in:`,
        ...summary.checkIns.map(
          (c, i) => `${i + 1}. ${c.name}: ${checkInStatus(c.reason, wallNow).status}`,
        ),
      ];
      return toolResultWithUi(lines.join("\n"), buildCustomerSummaryCard(summary, wallNow, language));
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      return formatToolFailed(`could not load the customer summary (${reason})`);
    }
  },
});
