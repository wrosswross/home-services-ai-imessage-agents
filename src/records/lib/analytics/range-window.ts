import { ANALYTICS_RANGES, type AnalyticsRange } from "./types";

export function isAnalyticsRange(value: string): value is AnalyticsRange {
  return (ANALYTICS_RANGES as string[]).includes(value);
}

/**
 * Same window math as GET /api/analytics/sources so a per-form table and the
 * business-wide source funnel can be compared for the same range.
 */
export function analyticsRangeWindow(
  range: AnalyticsRange,
  now = new Date(),
): { start: Date; end: Date } {
  const end = new Date(now);
  const start = new Date(end);
  if (range === "7d") start.setUTCDate(start.getUTCDate() - 7);
  else if (range === "30d") start.setUTCDate(start.getUTCDate() - 30);
  else if (range === "60d") start.setUTCDate(start.getUTCDate() - 60);
  else if (range === "90d") start.setUTCDate(start.getUTCDate() - 90);
  else if (range === "tm") {
    start.setUTCDate(1);
    start.setUTCHours(0, 0, 0, 0);
  } else if (range === "lm") {
    start.setUTCMonth(start.getUTCMonth() - 1, 1);
    start.setUTCHours(0, 0, 0, 0);
    const lastMonthEnd = new Date(start);
    lastMonthEnd.setUTCMonth(lastMonthEnd.getUTCMonth() + 1);
    lastMonthEnd.setUTCMilliseconds(-1);
    return { start, end: lastMonthEnd };
  } else if (range === "ytd") {
    start.setUTCMonth(0, 1);
    start.setUTCHours(0, 0, 0, 0);
  } else start.setTime(0);
  return { start, end };
}
