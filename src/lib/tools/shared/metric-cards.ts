// "How's business this month" metric card: revenue this
// month so far, change vs the same span last month, an 8-week trend, then
// Owed and Jobs done. Numbers come from village's shared revenue definitions.

import { localeTagForLanguage } from "@/lib/locale/types";
import { card } from "@/lib/tools/shared/card";
import { cardText, type CardLanguage } from "@/lib/tools/shared/card-copy";
import type { MetricCard } from "@/lib/tools/shared/card-payload";
import { cardMoney } from "@/lib/tools/shared/card-format";
import type { RevenueSummary } from "@/lib/village/revenue-summary-client";

/** "November" from "2026-11-01", in the owner's language. */
export function monthName(startKey: string, language: CardLanguage = "en"): string {
  return new Date(`${startKey.slice(0, 10)}T12:00:00Z`).toLocaleDateString(
    localeTagForLanguage(language),
    { month: "long", timeZone: "UTC" },
  );
}

const capitalize = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);

export function buildRevenueMetricCard(
  summary: RevenueSummary,
  language: CardLanguage = "en",
): MetricCard | null {
  const month = monthName(summary.monthToDate.start, language);
  const priorMonth = monthName(summary.priorMonthToDate.start, language);
  const weekly = summary.weekly.map((w) => w.cents);
  return card("metric", {
    label: cardText(language, "revenue"),
    periodLabel: cardText(language, "monthSoFar", { month: language === "en" ? month : capitalize(month) }),
    value: summary.monthToDate.revenueCents,
    unit: "cents",
    // A month with nothing collected has no base for "up N%".
    comparison:
      summary.priorMonthToDate.revenueCents > 0
        ? { value: summary.priorMonthToDate.revenueCents, periodLabel: priorMonth }
        : undefined,
    trend:
      weekly.length >= 2
        ? { values: weekly, label: cardText(language, "revenueByWeek", { n: weekly.length }) }
        : undefined,
    facts: [
      { label: cardText(language, "owed"), value: cardMoney(summary.owedCents) },
      { label: cardText(language, "jobsDone"), value: String(summary.monthToDate.jobsDone) },
    ],
    // Money shows paid this month and owed; Analytics' Overall tab leads with profit.
    open: { screen: "money" },
    quickReply: {
      label: cardText(language, "whatChangedLabel"),
      prompt: cardText(language, "whatChangedPrompt"),
    },
  });
}

/** The same numbers in words, so Vinny's reply matches the card. */
export function revenueSummaryLines(summary: RevenueSummary): string[] {
  const month = monthName(summary.monthToDate.start);
  const priorMonth = monthName(summary.priorMonthToDate.start);
  const change =
    summary.changePercent === null
      ? `nothing collected in the same days of ${priorMonth} to compare`
      : summary.changePercent === 0
        ? `same as the same days of ${priorMonth}`
        : `${summary.changePercent > 0 ? "up" : "down"} ${Math.abs(summary.changePercent)}% vs the same days of ${priorMonth}`;
  return [
    `Summary for ${month} so far (the card below shows these numbers; quote only these):`,
    `Card: revenue (paid invoices, by paid date, with tips) ${month} so far: ${cardMoney(summary.monthToDate.revenueCents)}, ${change}.`,
    `  Owed now (sent, viewed or overdue invoices): ${cardMoney(summary.owedCents)}. Jobs done this month: ${summary.monthToDate.jobsDone}.`,
    `  Weekly revenue, last ${summary.weekly.length} weeks: ${summary.weekly.map((w) => cardMoney(w.cents)).join(", ")}.`,
  ];
}
