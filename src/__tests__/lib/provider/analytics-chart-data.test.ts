import { describe, expect, it } from "vitest";

import {
  buildCategoryPieChart,
  buildDailyRevenueChart,
  buildStackedProfitChart,
  eachDayKeys,
} from "@/lib/provider/analytics-chart-data";

describe("analytics chart builders", () => {
  const window = {
    start: new Date("2026-08-01T00:00:00.000Z"),
    end: new Date("2026-08-04T00:00:00.000Z"),
    label: "this week",
  };

  it("includes the UTC calendar day that contains a mid-day end (through now)", () => {
    const keys = eachDayKeys(
      new Date("2026-07-10T12:00:00.000Z"),
      new Date("2026-08-08T16:20:00.000Z"),
    );
    expect(keys[0]).toBe("2026-07-10");
    expect(keys.at(-1)).toBe("2026-08-08");
  });

  it("keeps same-day invoice revenue on a last-30-days chart", () => {
    const throughNow = {
      start: new Date("2026-07-10T12:00:00.000Z"),
      end: new Date("2026-08-08T16:20:00.000Z"),
      label: "last 30 days",
    };
    const chart = buildDailyRevenueChart(throughNow, [
      { day: "2026-08-08", revenueCents: 94500, tipCents: 0 },
    ]);
    expect(chart?.series[0]?.values.reduce((a, b) => a + b, 0)).toBe(94500);
  });

  it("builds a daily revenue column chart", () => {
    const chart = buildDailyRevenueChart(window, [
      { day: "2026-08-01", revenueCents: 10000, tipCents: 0 },
      { day: "2026-08-02", revenueCents: 20000, tipCents: 0 },
    ]);

    expect(chart?.kind).toBe("chart");
    expect(chart?.v).toBe(1);
    expect(chart?.chartType).toBe("column");
    expect(chart?.unit).toBe("cents");
    expect(chart?.series[0]?.values.reduce((a, b) => a + b, 0)).toBe(30000);
  });

  it("stacks tips when present", () => {
    const chart = buildDailyRevenueChart(window, [
      { day: "2026-08-01", revenueCents: 10000, tipCents: 500 },
    ]);
    expect(chart?.chartType).toBe("stacked_column");
    expect(chart?.series.map((s) => s.key)).toEqual(["revenue", "tips"]);
  });

  it("builds a stacked profit chart", () => {
    const chart = buildStackedProfitChart(
      window,
      [{ day: "2026-08-01", revenueCents: 10000, tipCents: 1000 }],
      [{ day: "2026-08-01", expenseCents: 2500 }],
    );
    expect(chart?.chartType).toBe("stacked_column");
    expect(chart?.series).toHaveLength(3);
  });

  it("builds a category pie with Other bucket", () => {
    const rows = Array.from({ length: 8 }, (_, i) => ({
      label: `Cat ${i}`,
      totalCents: (i + 1) * 100,
    }));
    const chart = buildCategoryPieChart("Expenses", rows);
    expect(chart?.chartType).toBe("pie");
    expect(chart?.categories.at(-1)).toBe("Other");
  });
});
