import { createTool } from "@inngest/agent-kit";
import { z } from "zod";

import { requireCtx } from "@/lib/context";
import { buildChartWindow } from "@/lib/provider/chart-windows";
import {
  buildColumnFromLabeled,
  getCrewPayoutsByDay,
  getCrewPayoutsByMember,
} from "@/lib/provider/analytics-chart-data";
import { topMoneyDayLines } from "@/lib/tools/shared/chart-prose";
import { buildChartToolUi, toolResultWithUi, type ToolHandlerResult } from "@/lib/tools/shared/tool-ui-output";

function formatMoney(cents: number): string {
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(cents / 100);
}

function shortDay(isoDay: string): string {
  const d = new Date(`${isoDay}T12:00:00.000Z`);
  return d.toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
}

const params = z.object({
  window: z.enum(["this_week", "this_month", "last_30_days"]).default("this_month"),
  groupBy: z.enum(["person", "day"]).default("person"),
});

async function handleCrewCosts(input: {
  window: "this_week" | "this_month" | "last_30_days";
  groupBy: "person" | "day";
}): Promise<ToolHandlerResult> {
  const ctx = requireCtx();
  const chartWindow = buildChartWindow(input.window, new Date());

  if (input.groupBy === "day") {
    const daily = await getCrewPayoutsByDay(ctx.tenantId, chartWindow);
    const total = daily.reduce((s, d) => s + d.totalCents, 0);
    if (total === 0) {
      return `No crew costs logged for ${chartWindow.label}.`;
    }
    const chart = buildChartToolUi({
      chartType: "column",
      title: `Crew costs · ${chartWindow.label}`,
      unit: "cents",
      categories: daily.map((d) => shortDay(d.day)),
      series: [
        {
          key: "costs",
          label: "Crew costs",
          colorToken: "--analytics-series-1",
          values: daily.map((d) => d.totalCents),
        },
      ],
    });
    const dayLines = topMoneyDayLines(
      daily.map((d) => ({ day: d.day, cents: d.totalCents })),
    );
    return toolResultWithUi(
      [
        `Crew costs (expense accrual) for ${chartWindow.label}: ${formatMoney(total)}.`,
        ...dayLines,
        "For owed/paid settlement by job, use get_crew_payroll.",
      ].join("\n"),
      chart,
    );
  }

  const { rows, grandTotalCents, truncatedCount } = await getCrewPayoutsByMember(
    ctx.tenantId,
    chartWindow,
    8,
  );
  if (grandTotalCents === 0) {
    return `No crew costs logged for ${chartWindow.label}.`;
  }

  const lines = [
    `Crew costs (expense accrual) for ${chartWindow.label}: ${formatMoney(grandTotalCents)}.`,
    ...rows.map((r) => `  - ${r.label}: ${formatMoney(r.totalCents)}`),
  ];
  if (truncatedCount > 0) {
    lines.push(`  (${truncatedCount} additional name groups rolled into Other)`);
  }
  lines.push("For owed/paid settlement by job, use get_crew_payroll.");

  const chart = buildColumnFromLabeled(`Crew costs · ${chartWindow.label}`, rows);
  if (!chart) return lines.join("\n");
  return toolResultWithUi(lines.join("\n"), chart);
}

export const getCrewCosts = createTool({
  name: "get_crew_costs",
  description:
    "Chart accrued crew *cost* expenses (job_expenses category crew) for a time window, " +
    "by expense name/person or by day. This is P&L cost, not payroll settlement. " +
    "For owed vs marked-paid crew pay, or per-job reconciliation, use get_crew_payroll instead.",
  parameters: params,
  handler: async ({ window, groupBy }, _opts): Promise<ToolHandlerResult> =>
    handleCrewCosts({ window, groupBy }),
});
