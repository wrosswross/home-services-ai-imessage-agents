import { describe, expect, it } from "vitest";

import {
  stackedMoneyDayLines,
  topCountDayLines,
  topMoneyDayLines,
} from "@/lib/tools/shared/chart-prose";

describe("topMoneyDayLines", () => {
  it("lists every non-zero day chronologically so quieter bars stay answerable", () => {
    const lines = topMoneyDayLines(
      [
        { day: "2026-08-01", cents: 1000 },
        { day: "2026-08-03", cents: 24625 },
        { day: "2026-08-02", cents: 0 },
      ],
      31,
    );
    expect(lines[0]).toBe("Days with activity (also shown in the chart):");
    expect(lines[1]).toContain("Aug 1");
    expect(lines[1]).toContain("$10.00");
    expect(lines[2]).toContain("Aug 3");
    expect(lines[2]).toContain("$246.25");
  });
});

describe("topCountDayLines", () => {
  it("lists view days in calendar order", () => {
    const lines = topCountDayLines([
      { day: "2026-08-02", count: 12 },
      { day: "2026-08-01", count: 3 },
    ]);
    expect(lines[1]).toContain("3");
    expect(lines[2]).toContain("12");
  });
});

describe("stackedMoneyDayLines", () => {
  it("mirrors collections and expenses per day for stacked charts", () => {
    const lines = stackedMoneyDayLines([
      { day: "2026-08-01", collectionsCents: 10000, expenseCents: 2500 },
    ]);
    expect(lines[1]).toContain("collections $100.00");
    expect(lines[1]).toContain("expenses $25.00");
  });
});
