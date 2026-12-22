import { describe, expect, it } from "vitest";
import { isInSeason } from "@/records/lib/service-agreements/season";
import { priceForVisit } from "@/records/lib/service-agreements/pricing";
import { shiftScheduledAtByDays } from "@/records/lib/service-agreements/bulk-shift";
import {
  agreementRecurrenceSchema,
  createServiceAgreementSchema,
  normalizeAgreementRecurrence,
} from "@/records/lib/service-agreements/types";

describe("isInSeason", () => {
  it("treats null season bounds as always in season", () => {
    expect(isInSeason(7, null, null)).toBe(true);
    expect(isInSeason(1, undefined, undefined)).toBe(true);
  });

  it("handles a non-wrapping window (Apr–Oct)", () => {
    expect(isInSeason(4, 4, 10)).toBe(true);
    expect(isInSeason(7, 4, 10)).toBe(true);
    expect(isInSeason(10, 4, 10)).toBe(true);
    expect(isInSeason(3, 4, 10)).toBe(false);
    expect(isInSeason(11, 4, 10)).toBe(false);
  });

  it("handles a wrapping window (Nov–Mar)", () => {
    expect(isInSeason(11, 11, 3)).toBe(true);
    expect(isInSeason(12, 11, 3)).toBe(true);
    expect(isInSeason(1, 11, 3)).toBe(true);
    expect(isInSeason(3, 11, 3)).toBe(true);
    expect(isInSeason(4, 11, 3)).toBe(false);
    expect(isInSeason(10, 11, 3)).toBe(false);
  });

  it("rejects invalid months", () => {
    expect(() => isInSeason(0, 1, 12)).toThrow(RangeError);
    expect(() => isInSeason(5, 0, 12)).toThrow(RangeError);
  });
});

describe("priceForVisit", () => {
  const agreement = {
    recurringPriceCents: 5000,
    firstVisitPriceCents: 2500 as number | null,
  };

  it("uses firstVisitPriceCents for visit index 1 when set", () => {
    expect(priceForVisit(agreement, 1)).toBe(2500);
  });

  it("uses recurringPriceCents for visit index > 1", () => {
    expect(priceForVisit(agreement, 2)).toBe(5000);
    expect(priceForVisit(agreement, 10)).toBe(5000);
  });

  it("falls back to recurring when first visit price is null", () => {
    expect(priceForVisit({ recurringPriceCents: 5000, firstVisitPriceCents: null }, 1)).toBe(5000);
  });

  it("rejects visitIndex < 1", () => {
    expect(() => priceForVisit(agreement, 0)).toThrow(RangeError);
  });
});

describe("shiftScheduledAtByDays", () => {
  it("shifts calendar days while preserving UTC time-of-day", () => {
    const at = new Date("2026-07-15T14:30:00.000Z");
    const shifted = shiftScheduledAtByDays(at, 3);
    expect(shifted.toISOString()).toBe("2026-07-18T14:30:00.000Z");
  });

  it("supports negative day shifts", () => {
    const at = new Date("2026-07-15T09:00:00.000Z");
    expect(shiftScheduledAtByDays(at, -7).toISOString()).toBe("2026-07-08T09:00:00.000Z");
  });

  it("crosses month boundaries", () => {
    const at = new Date("2026-01-30T12:00:00.000Z");
    expect(shiftScheduledAtByDays(at, 3).toISOString()).toBe("2026-02-02T12:00:00.000Z");
  });
});

describe("normalizeAgreementRecurrence", () => {
  it("maps biweekly UX to weekly + interval 2", () => {
    expect(
      normalizeAgreementRecurrence({
        frequency: "biweekly",
        interval: 1,
        startDate: "2026-07-01",
        dayOfWeek: 2,
      }),
    ).toEqual({
      frequency: "weekly",
      interval: 2,
      startDate: "2026-07-01",
      dayOfWeek: 2,
    });
  });

  it("passes weekly interval 1–4 through", () => {
    expect(
      normalizeAgreementRecurrence({
        frequency: "weekly",
        interval: 3,
        startDate: "2026-07-01",
      }),
    ).toEqual({
      frequency: "weekly",
      interval: 3,
      startDate: "2026-07-01",
    });
  });

  it("passes monthly through with dayOfMonth", () => {
    expect(
      normalizeAgreementRecurrence({
        frequency: "monthly",
        interval: 1,
        startDate: "2026-07-01",
        dayOfMonth: 15,
      }),
    ).toEqual({
      frequency: "monthly",
      interval: 1,
      startDate: "2026-07-01",
      dayOfMonth: 15,
    });
  });
});

describe("create payload shaping", () => {
  const base = {
    serviceOfferingId: "11111111-1111-4111-8111-111111111111",
    customerName: "Jane Doe",
    customerPhone: "+14045550123",
    recurringPriceCents: 4500,
    scheduledAt: "2026-08-01T15:00:00.000Z",
    recurrence: {
      frequency: "weekly" as const,
      interval: 2,
      startDate: "2026-08-01",
      dayOfWeek: 5,
    },
  };

  it("accepts a valid create payload", () => {
    const parsed = createServiceAgreementSchema.safeParse(base);
    expect(parsed.success).toBe(true);
  });

  it("rejects weekly interval outside 1–4", () => {
    const parsed = agreementRecurrenceSchema.safeParse({
      frequency: "weekly",
      interval: 5,
      startDate: "2026-08-01",
    });
    expect(parsed.success).toBe(false);
  });

  it("requires dayOfMonth for monthly cadence", () => {
    const parsed = agreementRecurrenceSchema.safeParse({
      frequency: "monthly",
      interval: 1,
      startDate: "2026-08-01",
    });
    expect(parsed.success).toBe(false);
  });

  it("requires customerId or customerName", () => {
    const parsed = createServiceAgreementSchema.safeParse({
      ...base,
      customerName: undefined,
    });
    expect(parsed.success).toBe(false);
  });

  it("accepts biweekly in the create schema (normalized at create time)", () => {
    const parsed = createServiceAgreementSchema.safeParse({
      ...base,
      recurrence: {
        frequency: "biweekly",
        interval: 1,
        startDate: "2026-08-01",
        dayOfWeek: 1,
      },
    });
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(normalizeAgreementRecurrence(parsed.data.recurrence).interval).toBe(2);
    }
  });
});
