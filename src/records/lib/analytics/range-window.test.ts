import { describe, expect, it } from "vitest";
import { analyticsRangeWindow, isAnalyticsRange } from "@/records/lib/analytics/range-window";

describe("analyticsRangeWindow", () => {
  it("accepts the same range tokens as GET /api/analytics/sources", () => {
    expect(isAnalyticsRange("30d")).toBe(true);
    expect(isAnalyticsRange("yesterday")).toBe(false);
  });

  it("opens a 30-day completed-work window ending at now", () => {
    const now = new Date("2026-09-15T12:00:00.000Z");
    const { start, end } = analyticsRangeWindow("30d", now);
    expect(end.toISOString()).toBe(now.toISOString());
    expect(start.toISOString()).toBe("2026-08-16T12:00:00.000Z");
  });
});
