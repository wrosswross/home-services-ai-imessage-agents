import { createTool } from "@inngest/agent-kit";
import { z } from "zod";

import { requireCtx } from "@/lib/context";
import { getInboxBriefing } from "@/lib/inbox/briefing";
import { formatBookingWallClock } from "@/lib/scheduling/timezone";

export const getInboxBriefingTool = createTool({
  name: "get_inbox_briefing",
  description:
    "Morning rundown of what the provider should look at: today's job count (with " +
    "a short snippet), upcoming jobs in the next week, open Needs You count, and " +
    "unread customer thread count. Call for a morning rundown or 'what should I look at'. " +
    "Not the day's book (get_today_schedule), not decisions waiting (list_needs_you), " +
    "not who texted unanswered (list_unread_customer_threads).",
  parameters: z.object({}),
  handler: async (_input, _opts): Promise<string> => {
    const ctx = requireCtx();
    const briefing = await getInboxBriefing(ctx.tenantId, new Date());

    const lines: string[] = [];
    lines.push(
      `Today: ${briefing.todaysJobsCount} job${briefing.todaysJobsCount === 1 ? "" : "s"}` +
        (briefing.upcomingJobsCount > 0
          ? `, ${briefing.upcomingJobsCount} upcoming in the next week`
          : ""),
    );
    for (const job of briefing.todaysJobs) {
      const when = formatBookingWallClock(new Date(job.scheduledAt));
      const service = job.serviceName ?? "Job";
      lines.push(`  - ${when} ${service} with ${job.customerName}`);
    }
    lines.push(
      `Needs You open: ${briefing.openNeedsYouCount}`,
    );
    lines.push(
      `Unread customer threads: ${briefing.unreadCustomerThreadCount}`,
    );
    if (briefing.suggestedPrompt) {
      lines.push(`Suggested focus: ${briefing.suggestedPrompt}`);
    }
    return lines.join("\n");
  },
});
