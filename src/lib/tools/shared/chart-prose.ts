/**
 * Keep chart follow-ups answerable: every dollar/count the UI shows should
 * also appear in tool text the model can see on the next turn.
 */

function shortDay(isoDay: string): string {
  const d = new Date(`${isoDay}T12:00:00.000Z`);
  return d.toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
}

function formatMoneyCents(cents: number): string {
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(cents / 100);
}

/**
 * Non-zero day lines for money charts (chronological, capped).
 * Prefer the full series the chart paints over a "top N" shortlist so
 * follow-ups about quieter days stay answerable.
 * Example: "  - Aug 3: $120.00"
 */
export function topMoneyDayLines(
  daily: Array<{ day: string; cents: number }>,
  limit = 31,
): string[] {
  const ranked = daily
    .filter((d) => d.cents > 0)
    .sort((a, b) => a.day.localeCompare(b.day))
    .slice(0, limit);
  if (ranked.length === 0) return [];
  const omitted = daily.filter((d) => d.cents > 0).length - ranked.length;
  const lines = [
    "Days with activity (also shown in the chart):",
    ...ranked.map((d) => `  - ${shortDay(d.day)}: ${formatMoneyCents(d.cents)}`),
  ];
  if (omitted > 0) {
    lines.push(`  (${omitted} additional active day${omitted === 1 ? "" : "s"} omitted)`);
  }
  return lines;
}

/**
 * Non-zero day lines for count charts (page views, etc.).
 */
export function topCountDayLines(
  daily: Array<{ day: string; count: number }>,
  limit = 31,
): string[] {
  const ranked = daily
    .filter((d) => d.count > 0)
    .sort((a, b) => a.day.localeCompare(b.day))
    .slice(0, limit);
  if (ranked.length === 0) return [];
  const omitted = daily.filter((d) => d.count > 0).length - ranked.length;
  const lines = [
    "Days with activity (also shown in the chart):",
    ...ranked.map((d) => `  - ${shortDay(d.day)}: ${d.count.toLocaleString("en-US")}`),
  ];
  if (omitted > 0) {
    lines.push(`  (${omitted} additional active day${omitted === 1 ? "" : "s"} omitted)`);
  }
  return lines;
}

/**
 * Stacked profit charts show collections and expenses per day. Mirror both
 * so "what were expenses on Tuesday?" is answerable from tool text.
 */
export function stackedMoneyDayLines(
  daily: Array<{ day: string; collectionsCents: number; expenseCents: number }>,
  limit = 31,
): string[] {
  const ranked = daily
    .filter((d) => d.collectionsCents > 0 || d.expenseCents > 0)
    .sort((a, b) => a.day.localeCompare(b.day))
    .slice(0, limit);
  if (ranked.length === 0) return [];
  const omitted =
    daily.filter((d) => d.collectionsCents > 0 || d.expenseCents > 0).length - ranked.length;
  const lines = [
    "Days with activity (also shown in the chart):",
    ...ranked.map((d) => {
      const bits = [
        `collections ${formatMoneyCents(d.collectionsCents)}`,
        `expenses ${formatMoneyCents(d.expenseCents)}`,
      ];
      return `  - ${shortDay(d.day)}: ${bits.join(", ")}`;
    }),
  ];
  if (omitted > 0) {
    lines.push(`  (${omitted} additional active day${omitted === 1 ? "" : "s"} omitted)`);
  }
  return lines;
}
