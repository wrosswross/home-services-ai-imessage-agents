import { describe, expect, it } from "vitest";
import { isInSeason, isDateInSeason, monthInTimeZone } from "@/records/lib/service-agreements/season";
import { priceForVisit, resolveVisitPriceCents } from "@/records/lib/service-agreements/pricing";

describe("isInSeason", () => {
  it("treats null window as year-round", () => {
    expect(isInSeason(1, null, null)).toBe(true);
    expect(isInSeason(7, undefined, undefined)).toBe(true);
  });

  it("handles contiguous Apr–Nov", () => {
    expect(isInSeason(4, 4, 11)).toBe(true);
    expect(isInSeason(11, 4, 11)).toBe(true);
    expect(isInSeason(12, 4, 11)).toBe(false);
    expect(isInSeason(3, 4, 11)).toBe(false);
  });

  it("handles wrap Nov–Mar", () => {
    expect(isInSeason(11, 11, 3)).toBe(true);
    expect(isInSeason(1, 11, 3)).toBe(true);
    expect(isInSeason(3, 11, 3)).toBe(true);
    expect(isInSeason(6, 11, 3)).toBe(false);
  });
});

describe("priceForVisit / resolveVisitPriceCents", () => {
  it("uses firstVisitPriceCents for visit 1 when set", () => {
    expect(priceForVisit({ recurringPriceCents: 5000, firstVisitPriceCents: 8000 }, 1)).toBe(8000);
    expect(
      resolveVisitPriceCents({
        visitIndex: 1,
        recurringPriceCents: 5000,
        firstVisitPriceCents: 8000,
      }),
    ).toBe(8000);
  });

  it("uses recurring for later visits and when first is unset", () => {
    expect(priceForVisit({ recurringPriceCents: 5000, firstVisitPriceCents: 8000 }, 2)).toBe(5000);
    expect(priceForVisit({ recurringPriceCents: 5000, firstVisitPriceCents: null }, 1)).toBe(5000);
  });
});

describe("monthInTimeZone / isDateInSeason", () => {
  it("returns a 1–12 month for America/New_York", () => {
    const m = monthInTimeZone(new Date("2026-07-18T16:00:00.000Z"), "America/New_York");
    expect(m).toBeGreaterThanOrEqual(1);
    expect(m).toBeLessThanOrEqual(12);
  });

  it("respects season for a dated Instant", () => {
    expect(isDateInSeason(new Date("2026-07-18T16:00:00.000Z"), 4, 11, "UTC")).toBe(true);
    expect(isDateInSeason(new Date("2026-12-18T16:00:00.000Z"), 4, 11, "UTC")).toBe(false);
  });
});
