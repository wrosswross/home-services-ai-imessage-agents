import { createTool } from "@inngest/agent-kit";
import { z } from "zod";

import { requireCtx } from "@/lib/context";
import {
  buildColumnFromLabeled,
  getRevenueByCustomer,
} from "@/lib/provider/analytics-chart-data";
import { buildChartWindow } from "@/lib/provider/chart-windows";
import { formatToolOk } from "@/lib/tools/shared/format-tool-result";
import {
  toolResultWithUi,
  type ToolHandlerResult,
} from "@/lib/tools/shared/tool-ui-output";

function formatMoney(cents: number): string {
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(cents / 100);
}

export const getRevenueByCustomerTool = createTool({
  name: "get_revenue_by_customer",
  description:
    "Chart paid invoice revenue by customer for a time window (top customers). " +
    "Use when the provider asks who their top clients are or revenue by customer. " +
    "Counts status=paid invoices (including marked as paid) by paid_at.",
  parameters: z.object({
    window: z
      .enum(["this_week", "this_month", "last_30_days", "this_year"])
      .default("last_30_days"),
  }),
  handler: async ({ window }, _opts): Promise<ToolHandlerResult> => {
    const ctx = requireCtx();
    const chartWindow = buildChartWindow(window, new Date());
    const { rows, grandTotalCents, truncatedCount } = await getRevenueByCustomer(
      ctx.tenantId,
      chartWindow,
      8,
    );

    if (rows.length === 0) {
      return `No paid invoice revenue by customer for ${chartWindow.label}.`;
    }

    const lines = [
      `Top customers by revenue for ${chartWindow.label} (total ${formatMoney(grandTotalCents)}):`,
      ...rows.map((r) => `  - ${r.customerName}: ${formatMoney(r.totalCents)}`),
    ];
    if (truncatedCount > 0) {
      lines.push(`  (${truncatedCount} additional customers rolled into Other)`);
    }

    const chart = buildColumnFromLabeled(
      `Revenue by customer · ${chartWindow.label}`,
      rows.map((r) => ({ label: r.customerName, totalCents: r.totalCents })),
    );

    if (!chart) return formatToolOk(lines.join("\n"));
    return toolResultWithUi(formatToolOk(lines.join("\n")), chart);
  },
});
