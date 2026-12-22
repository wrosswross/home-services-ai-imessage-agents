import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { addMonthsClamped, isCycleExpired } from "@/records/lib/usage-cycle";

/**
 * These assertions are anchored to a fixed clock on purpose.
 *
 * The previous version built its fixtures from the real `new Date()` and
 * `setMonth(getMonth() - 1)`. That construction breaks on month-end days: run on
 * July 31, "one month ago" evaluates to July 1 (June 31 rolls forward), so the
 * "exactly 1 calendar month ago" case asserted the opposite of its own name and
 * failed the suite: a date-dependent red build roughly three days a month.
 */
const NOW = new Date(2026, 6, 31, 12, 0, 0); // Jul 31 2026, noon: a month end.

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
});

afterEach(() => {
  vi.useRealTimers();
});

/** Fixed offsets from the frozen clock, so no fixture depends on the real date. */
function daysBeforeNow(days: number): Date {
  return new Date(NOW.getTime() - days * 24 * 60 * 60 * 1000);
}

describe("addMonthsClamped", () => {
  it("clamps Jan 31 + 1 month to Feb 28 instead of overflowing to March", () => {
    const result = addMonthsClamped(new Date(2026, 0, 31), 1);
    expect(result.getFullYear()).toBe(2026);
    expect(result.getMonth()).toBe(1);
    expect(result.getDate()).toBe(28);
  });

  it("clamps to Feb 29 in a leap year", () => {
    const result = addMonthsClamped(new Date(2024, 0, 31), 1);
    expect(result.getMonth()).toBe(1);
    expect(result.getDate()).toBe(29);
  });

  it("clamps Mar 31 - 1 month to Feb 28 when subtracting", () => {
    const result = addMonthsClamped(new Date(2026, 2, 31), -1);
    expect(result.getMonth()).toBe(1);
    expect(result.getDate()).toBe(28);
  });

  it("leaves a day that exists in the target month untouched", () => {
    const result = addMonthsClamped(new Date(2026, 0, 15), 1);
    expect(result.getMonth()).toBe(1);
    expect(result.getDate()).toBe(15);
  });

  it("rolls the year over correctly in both directions", () => {
    expect(addMonthsClamped(new Date(2026, 11, 15), 1).getFullYear()).toBe(2027);
    expect(addMonthsClamped(new Date(2026, 0, 15), -1).getFullYear()).toBe(2025);
  });

  it("preserves the time of day", () => {
    const result = addMonthsClamped(new Date(2026, 0, 31, 9, 30, 15), 1);
    expect(result.getHours()).toBe(9);
    expect(result.getMinutes()).toBe(30);
    expect(result.getSeconds()).toBe(15);
  });
});

describe("isCycleExpired", () => {
  it("returns false when the cycle started now", () => {
    expect(isCycleExpired(new Date(NOW))).toBe(false);
  });

  it("returns false 15 days in", () => {
    expect(isCycleExpired(daysBeforeNow(15))).toBe(false);
  });

  it("returns true 32 days in", () => {
    expect(isCycleExpired(daysBeforeNow(32))).toBe(true);
  });

  it("returns true 60 days in", () => {
    expect(isCycleExpired(daysBeforeNow(60))).toBe(true);
  });

  // The anniversary boundary is asserted by moving the clock around a fixed
  // cycle start. Deriving the fixture the other way. `addMonthsClamped(NOW, -1)`
  // , does not round-trip, since Jul 31 clamps back to Jun 30 and forward again
  // to Jul 30, which is a day early rather than the exact boundary.
  const midMonthStart = new Date(2026, 5, 15, 12, 0, 0); // Jun 15 2026, noon.

  it("returns false one second before the monthly anniversary", () => {
    vi.setSystemTime(new Date(2026, 6, 15, 11, 59, 59));
    expect(isCycleExpired(midMonthStart)).toBe(false);
  });

  it("returns true exactly on the monthly anniversary", () => {
    vi.setSystemTime(new Date(2026, 6, 15, 12, 0, 0));
    expect(isCycleExpired(midMonthStart)).toBe(true);
  });

  it("expires a Jan 31 cycle on Feb 28 rather than granting an extra month", () => {
    const jan31 = new Date(2026, 0, 31, 12, 0, 0);

    // Feb 27: still inside the cycle.
    vi.setSystemTime(new Date(2026, 1, 27, 12, 0, 0));
    expect(isCycleExpired(jan31)).toBe(false);

    // Feb 28: the clamped anniversary, so the cycle rolls here. The unclamped
    // version overflowed to Mar 3 and handed the provider three free days.
    vi.setSystemTime(new Date(2026, 1, 28, 12, 0, 0));
    expect(isCycleExpired(jan31)).toBe(true);
  });

  it("does not expire a cycle early for a 30-day month", () => {
    const apr30 = new Date(2026, 3, 30, 12, 0, 0);
    vi.setSystemTime(new Date(2026, 4, 29, 12, 0, 0));
    expect(isCycleExpired(apr30)).toBe(false);
    vi.setSystemTime(new Date(2026, 4, 30, 12, 0, 0));
    expect(isCycleExpired(apr30)).toBe(true);
  });
});
