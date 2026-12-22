import { createTool } from "@inngest/agent-kit";
import { z } from "zod";

import { requireCtx } from "@/lib/context";
import { getOutboundEmailStats } from "@/lib/provider/email-stats";

export const getEmailStats = createTool({
  name: "get_email_stats",
  description:
    "Get outbound email statistics: how many sent, bounced, complained, or unsubscribed.",
  parameters: z.object({
    days: z.number().int().positive().default(30).describe(
      "Number of days to look back (default 30)",
    ),
  }),
  handler: async (input, _opts): Promise<string> => {
    const ctx = requireCtx();

    const now = new Date();
    const windowStart = new Date(now);
    windowStart.setDate(windowStart.getDate() - (input.days ?? 30));

    const stats = await getOutboundEmailStats(ctx.tenantId, windowStart, now);

    const lines = [
      `Email stats (last ${input.days ?? 30} days):`,
      `  Sent: ${stats.sent}`,
      `  Bounced: ${stats.bounced}`,
      `  Complaints: ${stats.complained}`,
      `  Unsubscribed: ${stats.unsubscribed}`,
    ];

    if (stats.bounced > 0 || stats.complained > 0) {
      lines.push("");
      lines.push("Use manage_suppression to view or manage blocked addresses.");
    }

    return lines.join("\n");
  },
});
