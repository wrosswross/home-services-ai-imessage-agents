import { createTool } from "@inngest/agent-kit";
import { z } from "zod";

import { requireCtx } from "@/lib/context";
import {
  buildDailyRevenueChart,
  getDailyInvoiceRevenue,
} from "@/lib/provider/analytics-chart-data";
import { buildChartWindow } from "@/lib/provider/chart-windows";
import * as providerData from "@/lib/provider/provider-data";
import { topMoneyDayLines } from "@/lib/tools/shared/chart-prose";
import { buildRevenueMetricCard, revenueSummaryLines } from "@/lib/tools/shared/metric-cards";
import { getRevenueSummary } from "@/lib/village/revenue-summary-client";
import { loadCardLanguage } from "@/lib/tools/shared/card-copy";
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

export const getBusinessSnapshot = createTool({
  name: "get_business_snapshot",
  description:
    "Return an earnings and activity summary for a given time window, with a " +
    "daily invoice-collections chart. Primary tool for 'How is my business doing?', " +
    "'how am I doing', or general business health (default window last_30_days). " +
    "Includes jobs completed, booking gross, payout, and invoice payments. " +
    "Invoice totals and the chart both count status=paid invoices by paid_at " +
    "(including marked as paid). For this_month the app shows a revenue card " +
    "(this month so far vs the same days last month, 8-week trend, owed, jobs done) and " +
    "the result carries only the card's numbers, so quote those.",
  parameters: z.object({
    window: z
      .enum(["this_week", "last_week", "this_month", "last_30_days"])
      .default("last_30_days")
      .describe("Time window for the summary"),
  }),
  handler: async ({ window }, _opts): Promise<ToolHandlerResult> => {
    const ctx = requireCtx();
    const chartWindow = buildChartWindow(window, new Date());

    // "This month" gets the revenue card. The card is month to date,
    // so other windows keep the chart rather than show a card for different dates.
    if (window === "this_month") {
      const [revenue, language] = await Promise.all([
        getRevenueSummary(ctx.tenantId),
        loadCardLanguage(ctx.tenantId, ctx.conversationId),
      ]);
      const metric = revenue ? buildRevenueMetricCard(revenue, language) : null;
      // Only the card's numbers, so Vinny's words can't state a different figure.
      if (revenue && metric) return toolResultWithUi(revenueSummaryLines(revenue).join("\n"), metric);
    }

    const [snap, daily] = await Promise.all([
      providerData.getEarningsSnapshot(ctx.tenantId, chartWindow.start, chartWindow.end),
      getDailyInvoiceRevenue(ctx.tenantId, chartWindow),
    ]);

    const chartTotal = daily.reduce((s, d) => s + d.revenueCents, 0);
    const lines: string[] = [
      `Summary for ${chartWindow.label}:`,
      `  Jobs completed: ${snap.bookingsCompleted}`,
      // Booking/job gross can differ from invoice collections; say so plainly.
      `  Booking gross (completed jobs): ${formatMoney(snap.grossCents)}`,
      `  Your payout: ${formatMoney(snap.payoutCents)}`,
      `  Invoice collections (paid invoices): ${snap.invoicesPaidCount} - ${formatMoney(snap.invoicesPaidTotalCents)}`,
    ];
    // Surface mismatches early if chart series and prose ever diverge.
    if (
      snap.invoicesPaidTotalCents > 0 &&
      chartTotal === 0
    ) {
      lines.push(
        `  (Note: invoice collections total is ${formatMoney(snap.invoicesPaidTotalCents)}; chart series was empty.)`,
      );
    }
    lines.push(
      ...topMoneyDayLines(
        daily.map((d) => ({ day: d.day, cents: d.revenueCents + d.tipCents })),
      ),
    );

    // Not this month, or Village unreachable: the daily collections chart, as before.
    lines.splice(5, 0, `  Chart below: daily invoice collections (not booking gross).`);
    const chart = buildDailyRevenueChart(chartWindow, daily);
    return toolResultWithUi(
      lines.join("\n"),
      chart && { ...chart, title: `Invoice collections · ${chartWindow.label}` },
    );
  },
});
