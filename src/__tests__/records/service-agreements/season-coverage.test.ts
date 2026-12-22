import { describe, expect, it } from "vitest";

import {
  carriedRenewedThroughSeason,
  currentOrLastSeasonYear,
  currentOrNextSeasonYear,
  initialRenewedThroughSeason,
  isDateCoveredByPlan,
  seasonYearOf,
} from "@/records/lib/service-agreements/season-coverage";

const MAR_NOV = { startMonth: 3, endMonth: 11 };
const NOV_MAR = { startMonth: 11, endMonth: 3 };
const YEAR_ROUND = { startMonth: null, endMonth: null };
const NY = "America/New_York";

const at = (iso: string) => new Date(iso);

describe("seasonYearOf", () => {
  it("names a normal season by its year", () => {
    expect(seasonYearOf(at("2026-03-02T15:00:00Z"), MAR_NOV)).toBe(2026);
    expect(seasonYearOf(at("2026-11-30T15:00:00Z"), MAR_NOV)).toBe(2026);
    expect(seasonYearOf(at("2026-12-05T15:00:00Z"), MAR_NOV)).toBeNull();
    expect(seasonYearOf(at("2027-02-15T15:00:00Z"), MAR_NOV)).toBeNull();
  });

  it("names a wrapping season by the year it starts in", () => {
    expect(seasonYearOf(at("2026-11-10T15:00:00Z"), NOV_MAR)).toBe(2026);
    expect(seasonYearOf(at("2026-12-31T15:00:00Z"), NOV_MAR)).toBe(2026);
    expect(seasonYearOf(at("2027-01-05T15:00:00Z"), NOV_MAR)).toBe(2026);
    expect(seasonYearOf(at("2027-03-31T15:00:00Z"), NOV_MAR)).toBe(2026);
    expect(seasonYearOf(at("2027-06-01T15:00:00Z"), NOV_MAR)).toBeNull();
  });

  it("reads the month in the provider's timezone", () => {
    // 2026-12-01 03:00 UTC is still Nov 30 in New York.
    expect(seasonYearOf(at("2026-12-01T03:00:00Z"), MAR_NOV, NY)).toBe(2026);
    expect(seasonYearOf(at("2026-12-01T03:00:00Z"), MAR_NOV, "UTC")).toBeNull();
  });

  it("is null for year-round plans", () => {
    expect(seasonYearOf(at("2026-07-01T15:00:00Z"), YEAR_ROUND)).toBeNull();
  });
});

describe("currentOrNextSeasonYear / currentOrLastSeasonYear", () => {
  it("normal season: before start, in season, after end", () => {
    expect(currentOrNextSeasonYear(at("2026-01-15T15:00:00Z"), MAR_NOV)).toBe(2026);
    expect(currentOrLastSeasonYear(at("2026-01-15T15:00:00Z"), MAR_NOV)).toBe(2025);
    expect(currentOrNextSeasonYear(at("2026-06-15T15:00:00Z"), MAR_NOV)).toBe(2026);
    expect(currentOrLastSeasonYear(at("2026-06-15T15:00:00Z"), MAR_NOV)).toBe(2026);
    expect(currentOrNextSeasonYear(at("2026-12-15T15:00:00Z"), MAR_NOV)).toBe(2027);
    expect(currentOrLastSeasonYear(at("2026-12-15T15:00:00Z"), MAR_NOV)).toBe(2026);
  });

  it("wrapping season: Jan (in season), Jul (off), Dec (in season)", () => {
    expect(currentOrNextSeasonYear(at("2027-01-15T15:00:00Z"), NOV_MAR)).toBe(2026);
    expect(currentOrLastSeasonYear(at("2027-01-15T15:00:00Z"), NOV_MAR)).toBe(2026);
    expect(currentOrNextSeasonYear(at("2027-07-15T15:00:00Z"), NOV_MAR)).toBe(2027);
    expect(currentOrLastSeasonYear(at("2027-07-15T15:00:00Z"), NOV_MAR)).toBe(2026);
    expect(currentOrNextSeasonYear(at("2027-12-15T15:00:00Z"), NOV_MAR)).toBe(2027);
  });
});

describe("isDateCoveredByPlan", () => {
  it("normal season (Mar to Nov): covers its own season only", () => {
    const plan = { season: MAR_NOV, renewedThroughSeason: 2026 };
    expect(isDateCoveredByPlan({ ...plan, date: at("2026-04-06T15:00:00Z") })).toBe(true);
    expect(isDateCoveredByPlan({ ...plan, date: at("2026-11-30T15:00:00Z") })).toBe(true);
    // Off-season Dec: never a plan visit.
    expect(isDateCoveredByPlan({ ...plan, date: at("2026-12-07T15:00:00Z") })).toBe(false);
  });

  it("wrapping season (Nov to Mar): Jan to Mar belong to the season that started in Nov", () => {
    const plan = { season: NOV_MAR, renewedThroughSeason: 2026 };
    expect(isDateCoveredByPlan({ ...plan, date: at("2026-11-09T15:00:00Z") })).toBe(true);
    expect(isDateCoveredByPlan({ ...plan, date: at("2027-02-01T15:00:00Z") })).toBe(true);
    expect(isDateCoveredByPlan({ ...plan, date: at("2027-03-29T15:00:00Z") })).toBe(true);
    // Next season (Nov 2027) is blocked.
    expect(isDateCoveredByPlan({ ...plan, date: at("2027-11-01T15:00:00Z") })).toBe(false);
  });

  it("plan created mid-season: the rest of that season is covered, next season is not", () => {
    // Sold Jul 14 2026 with its first visit that day.
    const marker = initialRenewedThroughSeason(MAR_NOV, at("2026-07-14T15:00:00Z"), NY);
    expect(marker).toBe(2026);
    const plan = { season: MAR_NOV, renewedThroughSeason: marker, timeZone: NY };
    expect(isDateCoveredByPlan({ ...plan, date: at("2026-09-01T15:00:00Z") })).toBe(true);
    expect(isDateCoveredByPlan({ ...plan, date: at("2027-03-01T15:00:00Z") })).toBe(false);
  });

  it("plan sold off-season for next season: covers next season", () => {
    const marker = initialRenewedThroughSeason(MAR_NOV, at("2027-03-08T15:00:00Z"), NY);
    expect(marker).toBe(2027);
    // A first visit booked in the off-season also points at the coming season.
    expect(initialRenewedThroughSeason(MAR_NOV, at("2026-12-20T15:00:00Z"), NY)).toBe(2027);
  });

  it("date in the next season is blocked", () => {
    expect(
      isDateCoveredByPlan({
        season: MAR_NOV,
        renewedThroughSeason: 2026,
        date: at("2027-03-02T15:00:00Z"),
      }),
    ).toBe(false);
  });

  it("date after a renewal is allowed", () => {
    expect(
      isDateCoveredByPlan({
        season: MAR_NOV,
        renewedThroughSeason: 2027,
        date: at("2027-03-02T15:00:00Z"),
      }),
    ).toBe(true);
    expect(
      isDateCoveredByPlan({
        season: NOV_MAR,
        renewedThroughSeason: 2027,
        date: at("2028-01-10T15:00:00Z"),
      }),
    ).toBe(true);
  });

  it("year-round plans are always covered, marker or not", () => {
    for (const iso of ["2026-01-01T15:00:00Z", "2027-07-04T15:00:00Z", "2031-12-31T15:00:00Z"]) {
      expect(
        isDateCoveredByPlan({ season: YEAR_ROUND, renewedThroughSeason: null, date: at(iso) }),
      ).toBe(true);
    }
    expect(
      isDateCoveredByPlan({
        season: null,
        renewedThroughSeason: null,
        date: at("2027-03-02T15:00:00Z"),
      }),
    ).toBe(true);
  });

  it("fails closed for a seasonal plan with no marker", () => {
    expect(
      isDateCoveredByPlan({
        season: MAR_NOV,
        renewedThroughSeason: null,
        date: at("2026-06-01T15:00:00Z"),
      }),
    ).toBe(false);
  });
});

describe("carriedRenewedThroughSeason (the migration backfill rule)", () => {
  const now = at("2026-12-01T17:00:00Z");

  it("a plan that ran this season (even since 2025) is good through this season", () => {
    expect(
      carriedRenewedThroughSeason({
        season: MAR_NOV,
        firstVisitAt: at("2025-04-07T14:00:00Z"),
        now,
        timeZone: NY,
      }),
    ).toBe(2026);
  });

  it("a plan created mid-season is good through that season", () => {
    expect(
      carriedRenewedThroughSeason({
        season: MAR_NOV,
        firstVisitAt: at("2026-08-10T14:00:00Z"),
        now,
        timeZone: NY,
      }),
    ).toBe(2026);
  });

  it("a plan already sold for next season keeps next season", () => {
    expect(
      carriedRenewedThroughSeason({
        season: MAR_NOV,
        firstVisitAt: at("2027-03-08T14:00:00Z"),
        now,
        timeZone: NY,
      }),
    ).toBe(2027);
  });

  it("a wrapping plan mid-season now keeps running to March, not next November", () => {
    const marker = carriedRenewedThroughSeason({
      season: NOV_MAR,
      firstVisitAt: at("2025-11-03T14:00:00Z"),
      now,
      timeZone: NY,
    });
    expect(marker).toBe(2026);
    const plan = { season: NOV_MAR, renewedThroughSeason: marker, timeZone: NY };
    expect(isDateCoveredByPlan({ ...plan, date: at("2027-03-15T14:00:00Z") })).toBe(true);
    expect(isDateCoveredByPlan({ ...plan, date: at("2027-11-01T14:00:00Z") })).toBe(false);
  });

  it("a wrapping plan in its off months points at the season that last ended", () => {
    expect(
      carriedRenewedThroughSeason({
        season: NOV_MAR,
        firstVisitAt: at("2025-11-03T14:00:00Z"),
        now: at("2026-07-01T14:00:00Z"),
        timeZone: NY,
      }),
    ).toBe(2025);
  });

  it("is null for year-round plans", () => {
    expect(
      carriedRenewedThroughSeason({
        season: YEAR_ROUND,
        firstVisitAt: at("2025-11-03T14:00:00Z"),
        now,
      }),
    ).toBeNull();
  });
});
