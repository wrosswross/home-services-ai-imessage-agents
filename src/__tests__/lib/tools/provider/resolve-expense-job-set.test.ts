import { describe, it, expect, vi, beforeEach } from "vitest";

const mockGetBookingsInRange = vi.hoisted(() => vi.fn());

vi.mock("@/lib/provider/provider-data", () => ({
  getBookingsInRange: mockGetBookingsInRange,
}));

vi.mock("@/lib/prisma", () => ({
  prisma: { $queryRaw: vi.fn() },
}));

import {
  resolveExpenseJobSet,
  splitAmountEven,
  splitAmountWeighted,
} from "@/lib/tools/provider/resolve-expense-job-set";
import type { BookingRow } from "@/lib/provider/provider-data";

const TENANT_ID = "tenant-1";

function makeBooking(id: string, scheduledAt: Date): BookingRow {
  return {
    id,
    scheduledAt,
    status: "scheduled",
    estimatedDurationMin: 60,
    customerFirstName: "Test",
    customerLastName: "Customer",
    customerPhone: "+14045550100",
    addressLine1: "123 Main St",
    city: "Atlanta",
    state: "GA",
    zip: "30301",
    quotedAmountCents: 5000,
    serviceCategoryName: "Lawn care",
  };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("splitAmountEven", () => {
  it("puts remainder cents on the first part", () => {
    expect(splitAmountEven(100, 3)).toEqual([34, 33, 33]);
    expect(splitAmountEven(10, 3)).toEqual([4, 3, 3]);
  });

  it("returns empty array for zero count", () => {
    expect(splitAmountEven(100, 0)).toEqual([]);
  });
});

describe("splitAmountWeighted", () => {
  it("distributes remainder to highest fractional weights", () => {
    expect(splitAmountWeighted(100, [1, 1, 1])).toEqual([34, 33, 33]);
    expect(splitAmountWeighted(100, [3, 2, 1])).toEqual([50, 33, 17]);
  });

  it("falls back to even split when total weight is zero", () => {
    expect(splitAmountWeighted(100, [0, 0])).toEqual([50, 50]);
  });
});

describe("resolveExpenseJobSet", () => {
  it("resolves bookings for a date_range selector", async () => {
    const start = new Date("2026-06-01T00:00:00Z");
    const end = new Date("2026-06-30T23:59:59Z");
    const bookings = [
      makeBooking("b-1", new Date("2026-06-10T14:00:00Z")),
      makeBooking("b-2", new Date("2026-06-15T10:00:00Z")),
    ];
    mockGetBookingsInRange.mockResolvedValue(bookings);

    const result = await resolveExpenseJobSet(TENANT_ID, {
      type: "date_range",
      startIso: start.toISOString(),
      endIso: end.toISOString(),
    });

    expect(result).toEqual({ ok: true, bookings });
    expect(mockGetBookingsInRange).toHaveBeenCalledWith(TENANT_ID, start, end);
  });

  it("returns invalid_date_range for bad ISO strings", async () => {
    const result = await resolveExpenseJobSet(TENANT_ID, {
      type: "date_range",
      startIso: "not-a-date",
      endIso: "2026-06-30T00:00:00Z",
    });

    expect(result).toEqual({ ok: false, reason: "invalid_date_range" });
    expect(mockGetBookingsInRange).not.toHaveBeenCalled();
  });
});
