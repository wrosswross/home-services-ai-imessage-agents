import { createTool } from "@inngest/agent-kit";
import { z } from "zod";

import { requireCtx } from "@/lib/context";
import * as parentData from "@/lib/parent/parent-data";

function formatDollars(cents: number): string {
  return `$${(cents / 100).toFixed(2)}`;
}

export const getMinorEarningsSummary = createTool({
  name: "get_minor_earnings_summary",
  description:
    "Get an earnings summary for the linked minor provider: jobs completed and " +
    "amounts earned this month, this year, and lifetime. Does not expose individual " +
    "customer names or invoice details.",
  parameters: z.object({}),
  handler: async (_input, _opts): Promise<string> => {
    const ctx = requireCtx();
    const id = ctx.scopedToProviderProfileId;
    if (!id) return "No linked provider found.";

    const summary = await parentData.getMinorEarningsSummary(id);

    if (summary.jobsLifetime === 0) {
      return "No completed jobs yet.";
    }

    return [
      `This month: ${summary.jobsThisMonth} job${summary.jobsThisMonth === 1 ? "" : "s"} - ${formatDollars(summary.thisMonthCents)}`,
      `This year: ${summary.jobsThisYear} job${summary.jobsThisYear === 1 ? "" : "s"} - ${formatDollars(summary.thisYearCents)}`,
      `Lifetime: ${summary.jobsLifetime} job${summary.jobsLifetime === 1 ? "" : "s"} - ${formatDollars(summary.lifetimeCents)}`,
    ].join("\n");
  },
});
