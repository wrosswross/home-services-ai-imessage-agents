import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({ street: vi.fn(), profile: vi.fn(), hours: vi.fn() }));
vi.mock("@/records/lib/prisma", () => ({
  prisma: { providerProfile: { findUnique: m.profile }, availability: { findMany: m.hours } },
}));
vi.mock("@/records/lib/route-proposals/load-street-day", () => ({ loadStreetWeekday: m.street }));

import { loadPlanStart, suggestPlanStart } from "@/records/lib/plans/plan-start";

const PROVIDER = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

describe("loadPlanStart", () => {
  beforeEach(() => {
    m.hours.mockReset();
    m.hours.mockResolvedValue([]);
  });

  it("uses the weekly route's street day for the address", async () => {
    m.profile.mockResolvedValue({ timezone: "America/New_York" });
    m.street.mockResolvedValue(2);
    const now = new Date("2026-12-05T15:00:00Z");
    const start = await loadPlanStart({
      providerProfileId: PROVIDER,
      latitude: 33.86,
      longitude: -84.33,
      season: { seasonStartMonth: 3, seasonEndMonth: 11 },
      now,
    });
    expect(m.street).toHaveBeenCalledWith(PROVIDER, { lat: 33.86, lng: -84.33 }, now);
    expect(start).toMatchObject({ dateKey: "2027-03-02", streetWeekday: 2 });
  });

  it("without coordinates, starts without a street day", async () => {
    m.street.mockClear();
    m.profile.mockResolvedValue({ timezone: null });
    const start = await loadPlanStart({
      providerProfileId: PROVIDER,
      latitude: null,
      longitude: null,
      season: { seasonStartMonth: null, seasonEndMonth: null },
      now: new Date("2027-06-08T15:00:00Z"),
    });
    expect(m.street).not.toHaveBeenCalled();
    expect(start.streetWeekday).toBeNull();
  });

  it("with no street day, skips to the next day the business works", async () => {
    m.street.mockResolvedValue(null);
    m.profile.mockResolvedValue({ timezone: "America/New_York" });
    // Mon to Fri hours. Saturday Nov 28, 2026: tomorrow is Sunday, so Monday.
    m.hours.mockResolvedValueOnce([1, 2, 3, 4, 5].map((dayOfWeek) => ({ dayOfWeek })));
    const start = await loadPlanStart({
      providerProfileId: PROVIDER,
      latitude: 33.86,
      longitude: -84.33,
      season: { seasonStartMonth: null, seasonEndMonth: null },
      now: new Date("2026-11-28T18:00:00Z"),
    });
    expect(start).toMatchObject({ dateKey: "2026-11-30", streetWeekday: null });
  });
});

describe("loadPlanStart dated hours", () => {
  it("uses dated hours when there are no weekly ones", async () => {
    m.street.mockResolvedValue(null);
    m.profile.mockResolvedValue({ timezone: "America/New_York" });
    m.hours.mockReset();
    m.hours.mockResolvedValueOnce([]).mockResolvedValueOnce([{ dayOfWeek: 2 }]);
    const start = await loadPlanStart({
      providerProfileId: PROVIDER,
      latitude: 33.86,
      longitude: -84.33,
      season: { seasonStartMonth: null, seasonEndMonth: null },
      now: new Date("2026-11-28T18:00:00Z"),
    });
    expect(start.dateKey).toBe("2026-12-01");
  });
});

describe("suggestPlanStart working days", () => {
  it("never suggests a closed day when the street day runs past the season", () => {
    // Nov 28, 2026 (Sat), season Mar to Nov, street day Tuesday: Tue Dec 1 is
    // off season, so the old code kept Sun Nov 29. Now it walks to Mon Nov 30.
    const start = suggestPlanStart({
      todayKey: "2026-11-28",
      season: { seasonStartMonth: 3, seasonEndMonth: 11 },
      streetWeekday: 2,
      workingWeekdays: [1, 2, 3, 4, 5],
    });
    expect(start.dateKey).toBe("2026-11-30");
  });

  it("keeps tomorrow when the business has no weekly hours", () => {
    const start = suggestPlanStart({
      todayKey: "2026-11-28",
      season: { seasonStartMonth: null, seasonEndMonth: null },
      streetWeekday: null,
      workingWeekdays: [],
    });
    expect(start.dateKey).toBe("2026-11-29");
  });

  it("a street day wins over weekly hours", () => {
    const start = suggestPlanStart({
      todayKey: "2026-11-28",
      season: { seasonStartMonth: null, seasonEndMonth: null },
      streetWeekday: 3,
      workingWeekdays: [1],
    });
    expect(start.dateKey).toBe("2026-12-02");
  });
});
