import { describe, expect, it } from "vitest";

import {
  isDateKey,
  monthInSeason,
  parsePlanOffer,
  planCadenceSpecSchema,
  planFirstVisitAt,
  planRecurrence,
} from "@/records/lib/plans/plan-offer";
import { isAllowedPlanStart, providerTodayKey, suggestPlanStart } from "@/records/lib/plans/plan-start";

describe("plan offer shape", () => {
  it("needs both season months or neither", () => {
    expect(
      planCadenceSpecSchema.safeParse({ frequency: "every_2_weeks", seasonStartMonth: 3 }).success,
    ).toBe(false);
    expect(
      planCadenceSpecSchema.parse({
        frequency: "every_2_weeks",
        seasonStartMonth: 3,
        seasonEndMonth: 11,
      }),
    ).toEqual({ frequency: "every_2_weeks", seasonStartMonth: 3, seasonEndMonth: 11 });
    expect(planCadenceSpecSchema.parse({ frequency: "weekly" })).toEqual({
      frequency: "weekly",
      seasonStartMonth: null,
      seasonEndMonth: null,
    });
  });

  it("keeps money in whole cents and drops a malformed stored offer", () => {
    expect(parsePlanOffer({ frequency: "weekly", pricePerVisitCents: 85.5 })).toBeNull();
    expect(parsePlanOffer({ frequency: "yearly", pricePerVisitCents: 8500 })).toBeNull();
    expect(parsePlanOffer({ frequency: "every_2_weeks", pricePerVisitCents: 8500 })).toEqual({
      frequency: "every_2_weeks",
      pricePerVisitCents: 8500,
      seasonStartMonth: null,
      seasonEndMonth: null,
    });
  });

  it("maps cadences onto the recurrence rule the plan builder uses", () => {
    // 2027-03-02 is a Tuesday.
    expect(planRecurrence("every_2_weeks", "2027-03-02")).toEqual({
      frequency: "weekly",
      interval: 2,
      startDate: "2027-03-02",
      dayOfWeek: 2,
    });
    expect(planRecurrence("weekly", "2027-03-02").interval).toBe(1);
    expect(planRecurrence("every_4_weeks", "2027-03-02").interval).toBe(4);
    expect(planRecurrence("monthly", "2027-03-02")).toEqual({
      frequency: "monthly",
      interval: 1,
      startDate: "2027-03-02",
      dayOfMonth: 2,
    });
  });

  it("stores the first visit as a 9:00 wall-clock slot", () => {
    expect(planFirstVisitAt("2027-03-02").toISOString()).toBe("2027-03-02T09:00:00.000Z");
  });

  it("knows wrapping seasons", () => {
    const winter = { seasonStartMonth: 11, seasonEndMonth: 3 };
    expect(monthInSeason(12, winter)).toBe(true);
    expect(monthInSeason(2, winter)).toBe(true);
    expect(monthInSeason(6, winter)).toBe(false);
    expect(monthInSeason(6, { seasonStartMonth: null, seasonEndMonth: null })).toBe(true);
  });

  it("rejects impossible days", () => {
    expect(isDateKey("2027-02-30")).toBe(false);
    expect(isDateKey("2027-03-02")).toBe(true);
  });
});

describe("start on the street's day", () => {
  const season = { seasonStartMonth: 3, seasonEndMonth: 11 };
  const allYear = { seasonStartMonth: null, seasonEndMonth: null };

  it("off season, starts on the street's weekday in the first week of the season", () => {
    // Dec 5, 2026 is off season: the next starts March 2027. Mar 2, 2027 is a Tuesday.
    const start = suggestPlanStart({ todayKey: "2026-12-05", season, streetWeekday: 2 });
    expect(start.dateKey).toBe("2027-03-02");
    expect(start.minDateKey).toBe("2026-12-06");
  });

  it("in season, the next street day after today", () => {
    // Fri Jun 4, 2027 -> next Tuesday Jun 8.
    expect(suggestPlanStart({ todayKey: "2027-06-04", season, streetWeekday: 2 }).dateKey).toBe(
      "2027-06-08",
    );
  });

  it("never today: the earliest is tomorrow", () => {
    // Tue Jun 8: tomorrow is Wed, so the next Tuesday is Jun 15.
    expect(
      suggestPlanStart({ todayKey: "2027-06-08", season: allYear, streetWeekday: 2 }).dateKey,
    ).toBe("2027-06-15");
  });

  it("with no plan visit near, starts tomorrow", () => {
    const start = suggestPlanStart({
      todayKey: "2027-06-08",
      season: allYear,
      streetWeekday: null,
    });
    expect(start).toMatchObject({ dateKey: "2027-06-09", streetWeekday: null });
  });

  it("stays in season when the street's day would fall after it ends", () => {
    // Tue Nov 30, 2027 is the season's last day; the street day is Friday (Dec 3).
    expect(suggestPlanStart({ todayKey: "2027-11-29", season, streetWeekday: 5 }).dateKey).toBe(
      "2027-11-30",
    );
  });

  it("allows another day only in the window and in season", () => {
    const window = { minDateKey: "2026-12-06", maxDateKey: "2027-12-31" };
    expect(isAllowedPlanStart("2027-03-09", window, season)).toBe(true);
    expect(isAllowedPlanStart("2027-01-12", window, season)).toBe(false);
    expect(isAllowedPlanStart("2026-12-05", window, allYear)).toBe(false);
    expect(isAllowedPlanStart("not-a-day", window, allYear)).toBe(false);
  });

  it("reads today in the provider's zone", () => {
    // 03:00Z on Mar 2 is still Mar 1 in New York.
    expect(providerTodayKey(new Date("2027-03-02T03:00:00Z"), "America/New_York")).toBe(
      "2027-03-01",
    );
  });
});
