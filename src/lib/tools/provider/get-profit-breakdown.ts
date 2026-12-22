import { createTool } from "@inngest/agent-kit";
import { z } from "zod";

import { requireCtx } from "@/lib/context";
import {
  buildStackedProfitChart,
  getDailyExpenses,
  getDailyInvoiceRevenue,
} from "@/lib/provider/analytics-chart-data";
import { buildChartWindow } from "@/lib/provider/chart-windows";
import { stackedMoneyDayLines } from "@/lib/tools/shared/chart-prose";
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

export const getProfitBreakdown = createTool({
  name: "get_profit_breakdown",
  description:
    "Chart revenue + tips vs expenses over a time window, with a profit summary. " +
    "Use when the provider asks about profit, margins, tips vs expenses, or a P&L style view. " +
    "Revenue is paid invoices (by paid_at); expenses are job_expenses by expense_date.",
  parameters: z.object({
    window: z
      .enum(["this_week", "last_week", "this_month", "last_30_days"])
      .default("last_30_days"),
  }),
  handler: async ({ window }, _opts): Promise<ToolHandlerResult> => {
    const ctx = requireCtx();
    const chartWindow = buildChartWindow(window, new Date());

    const [revenue, expenses] = await Promise.all([
      getDailyInvoiceRevenue(ctx.tenantId, chartWindow),
      getDailyExpenses(ctx.tenantId, chartWindow),
    ]);

    const revenueCents = revenue.reduce((s, d) => s + d.revenueCents, 0);
    const tipCents = revenue.reduce((s, d) => s + d.tipCents, 0);
    const expenseCents = expenses.reduce((s, d) => s + d.expenseCents, 0);
    const collected = revenueCents + tipCents;
    const profit = collected - expenseCents;
    const marginPct = collected > 0 ? Math.round((profit / collected) * 100) : 0;

    const byDay = new Map<string, { collectionsCents: number; expenseCents: number }>();
    for (const d of revenue) {
      const prev = byDay.get(d.day) ?? { collectionsCents: 0, expenseCents: 0 };
      prev.collectionsCents += d.revenueCents + d.tipCents;
      byDay.set(d.day, prev);
    }
    for (const d of expenses) {
      const prev = byDay.get(d.day) ?? { collectionsCents: 0, expenseCents: 0 };
      prev.expenseCents += d.expenseCents;
      byDay.set(d.day, prev);
    }

    const lines = [
      `Profit breakdown for ${chartWindow.label}:`,
      `  Revenue: ${formatMoney(revenueCents)}`,
      `  Tips: ${formatMoney(tipCents)}`,
      `  Expenses: ${formatMoney(expenseCents)}`,
      `  Profit: ${formatMoney(profit)} (${marginPct}%)`,
      ...stackedMoneyDayLines(
        [...byDay.entries()].map(([day, v]) => ({
          day,
          collectionsCents: v.collectionsCents,
          expenseCents: v.expenseCents,
        })),
      ),
    ];

    return toolResultWithUi(
      lines.join("\n"),
      buildStackedProfitChart(chartWindow, revenue, expenses),
    );
  },
});
