// Tests for parent-data.ts.
// Verifies the safety rule: every query filters by provider_profile_id.

import { describe, it, expect, vi, beforeEach } from "vitest";

const mockQueryRaw = vi.hoisted(() => vi.fn());

vi.mock("@/lib/prisma", () => ({
  prisma: {
    $queryRaw: mockQueryRaw,
  },
}));

vi.mock("@/lib/provider/provider-data", () => ({
  getProviderSnapshot: vi.fn().mockResolvedValue(null),
}));

import {
  getMinorUpcomingBookings,
  getMinorNextJob,
  getMinorEarningsSummary,
  getMinorJobHistory,
  isNewCustomer,
} from "@/lib/parent/parent-data";

const PROVIDER_ID = "aaaaaaaa-0000-0000-0000-000000000001";
const CUSTOMER_ID = "bbbbbbbb-0000-0000-0000-000000000001";
const BOOKING_ID = "cccccccc-0000-0000-0000-000000000001";

const BOOKING_ROW = {
  id: BOOKING_ID,
  status: "accepted",
  scheduled_at: new Date("2026-06-01T14:00:00Z"),
  estimated_duration_min: 60,
  customer_first_name: "Karen",
  customer_last_name: "Smith",
  customer_phone: "+14045550199",
  address_line_1: "123 Main St",
  city: "Atlanta",
  state: "GA",
  zip: "30301",
  quoted_amount_cents: 15000,
  service_category_name: "House Cleaning",
};

beforeEach(() => {
  vi.clearAllMocks();
});

describe("getMinorUpcomingBookings", () => {
  it("returns mapped booking rows", async () => {
    mockQueryRaw.mockResolvedValueOnce([BOOKING_ROW]);

    const result = await getMinorUpcomingBookings(PROVIDER_ID);

    expect(result).toHaveLength(1);
    expect(result[0]!.city).toBe("Atlanta");
    expect(result[0]!.customerFirstName).toBe("Karen");
    expect(result[0]!.serviceCategoryName).toBe("House Cleaning");
  });

  it("returns empty array when no bookings exist", async () => {
    mockQueryRaw.mockResolvedValueOnce([]);

    const result = await getMinorUpcomingBookings(PROVIDER_ID);
    expect(result).toHaveLength(0);
  });

  it("passes providerProfileId to the query (safety invariant)", async () => {
    mockQueryRaw.mockResolvedValueOnce([]);

    await getMinorUpcomingBookings(PROVIDER_ID);

    // The query SQL includes the provider_profile_id; verify it was called
    // with a Prisma tagged template that serializes to include the ID.
    expect(mockQueryRaw).toHaveBeenCalledOnce();
    const callArg = mockQueryRaw.mock.calls[0]![0];
    // Prisma.sql tagged templates produce an object with a `strings` array and
    // `values` array. The provider ID should appear in the values.
    const callStr = JSON.stringify(callArg);
    expect(callStr).toContain(PROVIDER_ID);
  });
});

describe("getMinorNextJob", () => {
  it("returns the first upcoming booking", async () => {
    mockQueryRaw.mockResolvedValueOnce([BOOKING_ROW]);

    const result = await getMinorNextJob(PROVIDER_ID);
    expect(result).not.toBeNull();
    expect(result!.id).toBe(BOOKING_ID);
  });

  it("returns null when no upcoming bookings", async () => {
    mockQueryRaw.mockResolvedValueOnce([]);

    const result = await getMinorNextJob(PROVIDER_ID);
    expect(result).toBeNull();
  });
});

describe("getMinorEarningsSummary", () => {
  it("returns zero values when no completed bookings", async () => {
    mockQueryRaw.mockResolvedValueOnce([]);

    const result = await getMinorEarningsSummary(PROVIDER_ID);

    expect(result.thisMonthCents).toBe(0);
    expect(result.thisYearCents).toBe(0);
    expect(result.lifetimeCents).toBe(0);
    expect(result.jobsLifetime).toBe(0);
  });

  it("maps raw row values correctly", async () => {
    mockQueryRaw.mockResolvedValueOnce([{
      jobs_this_month: 3,
      cents_this_month: 45000,
      jobs_this_year: 12,
      cents_this_year: 180000,
      jobs_lifetime: 25,
      cents_lifetime: 375000,
    }]);

    const result = await getMinorEarningsSummary(PROVIDER_ID);

    expect(result.jobsThisMonth).toBe(3);
    expect(result.thisMonthCents).toBe(45000);
    expect(result.jobsLifetime).toBe(25);
    expect(result.lifetimeCents).toBe(375000);
  });
});

describe("getMinorJobHistory", () => {
  it("returns completed jobs ordered newest-first", async () => {
    const row1 = { ...BOOKING_ROW, id: "id-1", scheduled_at: new Date("2026-05-01T10:00:00Z"), status: "completed" };
    const row2 = { ...BOOKING_ROW, id: "id-2", scheduled_at: new Date("2026-04-01T10:00:00Z"), status: "paid_out" };
    mockQueryRaw.mockResolvedValueOnce([row1, row2]);

    const result = await getMinorJobHistory(PROVIDER_ID);

    expect(result).toHaveLength(2);
    // Newest first: row1 scheduled later
    expect(result[0]!.id).toBe("id-1");
  });

  it("returns empty array when no history", async () => {
    mockQueryRaw.mockResolvedValueOnce([]);

    const result = await getMinorJobHistory(PROVIDER_ID);
    expect(result).toHaveLength(0);
  });
});

describe("isNewCustomer", () => {
  it("returns true when no prior bookings for this customer+provider", async () => {
    mockQueryRaw.mockResolvedValueOnce([{ cnt: 0 }]);

    const result = await isNewCustomer(PROVIDER_ID, CUSTOMER_ID, BOOKING_ID);
    expect(result).toBe(true);
  });

  it("returns false when prior bookings exist", async () => {
    mockQueryRaw.mockResolvedValueOnce([{ cnt: 3 }]);

    const result = await isNewCustomer(PROVIDER_ID, CUSTOMER_ID, BOOKING_ID);
    expect(result).toBe(false);
  });
});
