import { describe, expect, it } from "vitest";
import { nextOccurrence, occurrencesInWindow } from "@/records/inngest/functions/recurrence-generator";
import { isInSeason } from "@/records/lib/service-agreements/season";
import { getZonedParts } from "@/records/lib/service-agreements/timezone";

describe("nextOccurrence", () => {
  it("steps weekly × interval 3 by 21 days (UTC)", () => {
    const from = new Date("2026-04-01T15:30:00.000Z");
    const next = nextOccurrence(from, "weekly", 3, "UTC");
    expect(next.toISOString()).toBe("2026-04-22T15:30:00.000Z");
  });

  it("treats biweekly as weekly × 2 (14-day step)", () => {
    const from = new Date("2026-04-01T15:30:00.000Z");
    const biweekly = nextOccurrence(from, "biweekly", 1, "UTC");
    const weekly2 = nextOccurrence(from, "weekly", 2, "UTC");
    expect(biweekly.toISOString()).toBe(weekly2.toISOString());
    expect(biweekly.toISOString()).toBe("2026-04-15T15:30:00.000Z");
  });

  it("preserves America/New_York wall-clock across a weekly step (incl. DST)", () => {
    // 2026-03-07 10:00 EST → 2026-03-14 10:00 EDT (spring forward was Mar 8).
    const from = new Date("2026-03-07T15:00:00.000Z");
    const before = getZonedParts(from, "America/New_York");
    expect(before.hour).toBe(10);

    const next = nextOccurrence(from, "weekly", 1, "America/New_York");
    const parts = getZonedParts(next, "America/New_York");
    expect(parts.year).toBe(2026);
    expect(parts.month).toBe(3);
    expect(parts.day).toBe(14);
    expect(parts.hour).toBe(10);
    expect(parts.minute).toBe(0);
  });
});

describe("isInSeason", () => {
  it("returns true when season bounds are null", () => {
    expect(isInSeason(7, null, null)).toBe(true);
    expect(isInSeason(1, null, 10)).toBe(true);
    expect(isInSeason(1, 4, null)).toBe(true);
  });

  it("handles inclusive non-wrapping windows", () => {
    expect(isInSeason(4, 4, 10)).toBe(true);
    expect(isInSeason(10, 4, 10)).toBe(true);
    expect(isInSeason(3, 4, 10)).toBe(false);
    expect(isInSeason(11, 4, 10)).toBe(false);
  });

  it("handles wrapping windows (Nov–Mar)", () => {
    expect(isInSeason(11, 11, 3)).toBe(true);
    expect(isInSeason(1, 11, 3)).toBe(true);
    expect(isInSeason(3, 11, 3)).toBe(true);
    expect(isInSeason(6, 11, 3)).toBe(false);
  });
});

describe("occurrencesInWindow season skip", () => {
  it("skips occurrences outside the season window", () => {
    const anchor = new Date("2026-10-01T14:00:00.000Z");
    const now = new Date("2026-09-30T00:00:00.000Z");
    const windowEnd = new Date("2026-11-15T00:00:00.000Z");

    const dates = occurrencesInWindow(anchor, "weekly", 1, now, windowEnd, null, "UTC", {
      startMonth: 4,
      endMonth: 10,
      renewedThroughSeason: 2026,
    });

    // Oct weeks in season; November weeks skipped (UTC month index 10 = Nov).
    const months = dates.map((d) => d.getUTCMonth() + 1);
    expect(dates.length).toBeGreaterThan(0);
    expect(months.every((m) => m === 10)).toBe(true);
    expect(dates.some((d) => d.getUTCMonth() === 10)).toBe(false);
  });

  it("includes all occurrences when season is null", () => {
    const anchor = new Date("2026-10-01T14:00:00.000Z");
    const now = new Date("2026-09-30T00:00:00.000Z");
    const windowEnd = new Date("2026-11-15T00:00:00.000Z");

    const withSeason = occurrencesInWindow(anchor, "weekly", 1, now, windowEnd, null, "UTC", {
      startMonth: 4,
      endMonth: 10,
      renewedThroughSeason: 2026,
    });
    const withoutSeason = occurrencesInWindow(
      anchor,
      "weekly",
      1,
      now,
      windowEnd,
      null,
      "UTC",
      null,
    );

    expect(withoutSeason.length).toBeGreaterThan(withSeason.length);
  });
});

describe("occurrencesInWindow season end", () => {
  // Mar to Nov plan, Mondays at 10:00 New York, good through 2026.
  const tz = "America/New_York";
  const anchor = new Date("2026-03-02T15:00:00.000Z");
  const marSeason = (renewedThroughSeason: number | null) => ({
    startMonth: 3,
    endMonth: 11,
    renewedThroughSeason,
  });

  it("makes nothing for next season when the plan isn't renewed", () => {
    // Jan 21 2027: the 40-day window first reaches Mar 1 2027.
    const now = new Date("2027-01-25T11:00:00.000Z");
    const windowEnd = new Date(now.getTime() + 40 * 86_400_000);
    const dates = occurrencesInWindow(
      anchor,
      "weekly",
      1,
      now,
      windowEnd,
      null,
      tz,
      marSeason(2026),
    );
    expect(dates).toEqual([]);
  });

  it("makes next season's visits once renewed through it", () => {
    const now = new Date("2027-01-25T11:00:00.000Z");
    const windowEnd = new Date(now.getTime() + 40 * 86_400_000);
    const dates = occurrencesInWindow(
      anchor,
      "weekly",
      1,
      now,
      windowEnd,
      null,
      tz,
      marSeason(2027),
    );
    expect(dates.length).toBeGreaterThan(0);
    expect(dates[0]!.toISOString()).toBe("2027-03-01T15:00:00.000Z");
  });

  it("still finishes the current season", () => {
    const now = new Date("2026-11-01T11:00:00.000Z");
    const windowEnd = new Date(now.getTime() + 40 * 86_400_000);
    const dates = occurrencesInWindow(
      anchor,
      "weekly",
      1,
      now,
      windowEnd,
      null,
      tz,
      marSeason(2026),
    );
    expect(dates.length).toBe(5); // Nov 2, 9, 16, 23, 30
    expect(dates.every((d) => d.getUTCMonth() === 10)).toBe(true);
  });

  it("year-round (null season months) is unchanged", () => {
    const now = new Date("2027-01-25T11:00:00.000Z");
    const windowEnd = new Date(now.getTime() + 40 * 86_400_000);
    const yearRound = occurrencesInWindow(anchor, "weekly", 1, now, windowEnd, null, tz, {
      startMonth: null,
      endMonth: null,
      renewedThroughSeason: null,
    });
    const noSeason = occurrencesInWindow(anchor, "weekly", 1, now, windowEnd, null, tz, null);
    expect(yearRound.length).toBe(6);
    expect(yearRound.map((d) => d.toISOString())).toEqual(noSeason.map((d) => d.toISOString()));
  });
});
