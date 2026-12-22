// Tests for provider-data.ts: verifying tenantId filtering in every query.

import { describe, it, expect, vi, beforeEach } from "vitest";
import { Prisma } from "@prisma/client";

const mockQueryRaw = vi.hoisted(() => vi.fn().mockResolvedValue([]));
const mockExecuteRaw = vi.hoisted(() => vi.fn().mockResolvedValue(0));
// getTodaysBookings resolves the provider's timezone via comms.provider_preferences
// (Prisma ORM, not $queryRaw) before computing the day window.
const mockFindUniqueProviderPreferences = vi.hoisted(() =>
  vi.fn().mockResolvedValue(null),
);

vi.mock("@/lib/prisma", () => ({
  prisma: {
    $queryRaw: mockQueryRaw,
    $executeRaw: mockExecuteRaw,
    providerPreferences: {
      findUnique: mockFindUniqueProviderPreferences,
    },
  },
}));

beforeEach(() => {
  vi.clearAllMocks();
  mockQueryRaw.mockResolvedValue([]);
  mockFindUniqueProviderPreferences.mockResolvedValue(null);
});

import {
  combineSnapshotRating,
  getProviderSnapshot,
  getProviderPublicContact,
  getTodaysBookings,
  getUpcomingBookings,
  listRecentQuotes,
  listRecentInvoices,
  getServiceMenu,
  getRecurringAvailability,
  getCrewRoster,
  getEarningsSnapshot,
  lookupCustomer,
  lookupCustomerFromActors,
  lookupCustomerFromCrm,
  findExistingCustomerProfileId,
  getNextActiveBookingForCustomer,
  getCrewNextActiveBooking,
  resolvePublicCrewMemberId,
} from "@/lib/provider/provider-data";

const TENANT = "aaaaaaaa-0000-0000-0000-000000000001";

describe("getProviderPublicContact", () => {
  it("passes tenantId to $queryRaw as a bound parameter", async () => {
    await getProviderPublicContact(TENANT);
    expect(mockQueryRaw).toHaveBeenCalledOnce();
    const sqlArg = mockQueryRaw.mock.calls[0]![0] as Prisma.Sql;
    expect(sqlArg.values).toContain(TENANT);
  });

  it("returns null when no rows", async () => {
    mockQueryRaw.mockResolvedValueOnce([]);
    expect(await getProviderPublicContact(TENANT)).toBeNull();
  });

  it("builds booking url only when storefront enabled and slug present", async () => {
    mockQueryRaw.mockResolvedValueOnce([
      {
        business_name: "Shine Co",
        owner_first_name: "Drew",
        slug: "shine-co",
        storefront_enabled: true,
        external_phone: "+14045550100",
        account_phone: "+14045559999",
        account_email: "drew@shine.example.com",
      },
    ]);
    const contact = await getProviderPublicContact(TENANT);
    expect(contact).not.toBeNull();
    expect(contact!.bookingUrl).toBe("https://village.example.com/s/shine-co");
    // external_phone wins over the account phone.
    expect(contact!.phone).toBe("+14045550100");
    expect(contact!.email).toBe("drew@shine.example.com");
  });

  it("returns null booking url when storefront disabled", async () => {
    mockQueryRaw.mockResolvedValueOnce([
      {
        business_name: "Shine Co",
        owner_first_name: "Drew",
        slug: "shine-co",
        storefront_enabled: false,
        external_phone: null,
        account_phone: "+14045559999",
        account_email: null,
      },
    ]);
    const contact = await getProviderPublicContact(TENANT);
    expect(contact!.bookingUrl).toBeNull();
    // Falls back to the account phone when external_phone is blank.
    expect(contact!.phone).toBe("+14045559999");
    expect(contact!.email).toBeNull();
  });
});

describe("getProviderSnapshot", () => {
  it("passes tenantId to $queryRaw as a bound parameter", async () => {
    await getProviderSnapshot(TENANT);
    expect(mockQueryRaw).toHaveBeenCalledOnce();
    const sqlArg = mockQueryRaw.mock.calls[0]![0] as Prisma.Sql;
    expect(sqlArg.values).toContain(TENANT);
  });

  it("returns null when no rows", async () => {
    mockQueryRaw.mockResolvedValueOnce([]);
    const result = await getProviderSnapshot(TENANT);
    expect(result).toBeNull();
  });

  it("maps row fields to camelCase", async () => {
    mockQueryRaw.mockResolvedValueOnce([
      {
        provider_profile_id: TENANT,
        business_name: "Patel Plumbing",
        owner_first_name: "Drew",
        owner_last_name: "Patel",
        owner_phone: "+14045550100",
        zip: null,
        city: null,
        state: null,
        tier: "STARTING",
        village_rating_avg: 4.8,
        village_rating_count: 42,
        google_rating_avg: null,
        google_rating_count: null,
        google_rows_avg: null,
        google_rows_count: 0,
        jobs_completed: 87,
        is_available: true,
      },
    ]);
    const snap = await getProviderSnapshot(TENANT);
    expect(snap).not.toBeNull();
    expect(snap!.businessName).toBe("Patel Plumbing");
    expect(snap!.ratingAvg).toBe(4.8);
    expect(snap!.ratingCount).toBe(42);
    expect(snap!.isAvailable).toBe(true);
  });

  it("reads ratings from review rows, never the stored profile rating", async () => {
    await getProviderSnapshot(TENANT);
    const sqlArg = mockQueryRaw.mock.calls[0]![0] as Prisma.Sql;
    expect(sqlArg.sql).not.toMatch(/pp\.rating_avg|pp\.rating_count/);
    expect(sqlArg.sql).toMatch(/FROM public\.reviews r/);
    expect(sqlArg.sql).toMatch(/is_hidden_by_provider = false/);
    expect(sqlArg.sql).toMatch(/FROM public\.google_reviews g/);
  });
});

describe("combineSnapshotRating", () => {
  const base = {
    village_rating_avg: null,
    village_rating_count: 0,
    google_rating_avg: null,
    google_rating_count: null,
    google_rows_avg: null,
    google_rows_count: 0,
  };

  it("has no rating when there are no review rows", () => {
    expect(combineSnapshotRating(base)).toEqual({ ratingAvg: null, ratingCount: 0 });
  });

  it("weights Village reviews with the synced Google rating", () => {
    expect(
      combineSnapshotRating({
        ...base,
        village_rating_avg: 5,
        village_rating_count: 2,
        google_rating_avg: "4.0",
        google_rating_count: 2,
        google_rows_avg: 1,
        google_rows_count: 1,
      }),
    ).toEqual({ ratingAvg: 4.5, ratingCount: 4 });
  });

  it("falls back to visible Google review rows when there is no place rating", () => {
    expect(
      combineSnapshotRating({ ...base, google_rows_avg: 4.333, google_rows_count: 3 }),
    ).toEqual({ ratingAvg: 4.3, ratingCount: 3 });
  });
});

describe("getTodaysBookings", () => {
  it("passes tenantId as a bound parameter", async () => {
    await getTodaysBookings(TENANT, new Date());
    const sqlArg = mockQueryRaw.mock.calls[0]![0] as Prisma.Sql;
    expect(sqlArg.values).toContain(TENANT);
  });

  it("COALESCEs profile user fields with denormalized booking customer_* columns", async () => {
    await getTodaysBookings(TENANT, new Date());
    const sqlArg = mockQueryRaw.mock.calls[0]![0] as Prisma.Sql;
    expect(sqlArg.sql).toMatch(/COALESCE\s*\(\s*u\.first_name\s*,\s*b\.customer_name\s*\)/i);
    expect(sqlArg.sql).toMatch(/COALESCE\s*\(\s*u\.phone\s*,\s*b\.customer_phone\s*\)/i);
  });

  it("includes completed jobs (calendar parity) and only excludes cancelled", async () => {
    await getTodaysBookings(TENANT, new Date());
    const sqlArg = mockQueryRaw.mock.calls[0]![0] as Prisma.Sql;
    expect(sqlArg.sql).toMatch(/status\s+NOT\s+IN\s*\(\s*'cancelled'\s*\)/i);
    expect(sqlArg.sql).not.toMatch(/'completed'/i);
    expect(sqlArg.sql).not.toMatch(/'paid_out'/i);
  });

  const dayWindowParams = (): [string | undefined, string | undefined] => {
    const sqlArg = mockQueryRaw.mock.calls[0]![0] as Prisma.Sql;
    const isoParams = sqlArg.values.filter(
      (v): v is string => typeof v === "string" && !Number.isNaN(Date.parse(v)),
    );
    const [dayStartStr, dayEndStr] = isoParams.slice(-2);
    return [dayStartStr, dayEndStr];
  };

  it("picks today in the provider's zone but windows the wall-clock date (00:00Z to 00:00Z)", async () => {
    mockFindUniqueProviderPreferences.mockResolvedValueOnce({
      quietHoursTimezone: "America/Los_Angeles",
    });

    // 1pm PDT on July 16, 2026.
    await getTodaysBookings(TENANT, new Date("2026-07-16T20:00:00.000Z"));

    expect(mockFindUniqueProviderPreferences).toHaveBeenCalledWith({
      where: { tenantId: TENANT },
      select: { quietHoursTimezone: true },
    });

    // Slots are wall-clock digits, so a 6am Pacific job is 06:00Z and must be
    // inside. The old zone-shifted window (07:00Z..07:00Z) dropped it.
    expect(dayWindowParams()).toEqual([
      "2026-07-16T00:00:00.000Z",
      "2026-07-17T00:00:00.000Z",
    ]);
  });

  it("11:30pm Friday Pacific is still Friday", async () => {
    mockFindUniqueProviderPreferences.mockResolvedValueOnce({
      quietHoursTimezone: "America/Los_Angeles",
    });
    // Fri Oct 23 2026 11:30pm PDT = Sat 06:30Z.
    await getTodaysBookings(TENANT, new Date("2026-10-24T06:30:00.000Z"));
    expect(dayWindowParams()).toEqual([
      "2026-10-23T00:00:00.000Z",
      "2026-10-24T00:00:00.000Z",
    ]);
  });

  it("Eastern owners keep the same date", async () => {
    mockFindUniqueProviderPreferences.mockResolvedValueOnce(null);
    // 11:30pm EDT on July 16 (03:30Z July 17).
    await getTodaysBookings(TENANT, new Date("2026-07-17T03:30:00.000Z"));
    expect(dayWindowParams()).toEqual([
      "2026-07-16T00:00:00.000Z",
      "2026-07-17T00:00:00.000Z",
    ]);
  });

  it("uses an exclusive upper bound so a job at next-day local midnight is not double-counted", async () => {
    mockFindUniqueProviderPreferences.mockResolvedValueOnce(null);
    await getTodaysBookings(TENANT, new Date("2026-07-16T18:00:00.000Z"));
    const sqlArg = mockQueryRaw.mock.calls[0]![0] as Prisma.Sql;
    expect(sqlArg.sql).not.toMatch(/scheduled_at\s*<=/i);
    expect(sqlArg.sql).toMatch(/scheduled_at\s*<\s*[^=]/i);
  });

  it("maps denormalized-only contact (null profile) into BookingRow", async () => {
    const scheduledAt = new Date("2026-07-15T15:00:00Z");
    mockQueryRaw.mockResolvedValueOnce([
      {
        id: "booking-denorm",
        status: "accepted",
        scheduled_at: scheduledAt,
        estimated_duration_min: 60,
        customer_first_name: "Storefront Guest",
        customer_last_name: null,
        customer_phone: "+14045550199",
        address_line_1: "1 Main St",
        city: "Atlanta",
        state: "GA",
        zip: "30308",
        quoted_amount_cents: 5000,
        service_category_name: "Lawn Care",
      },
    ]);
    const rows = await getTodaysBookings(TENANT, new Date());
    expect(rows).toHaveLength(1);
    expect(rows[0]!.customerFirstName).toBe("Storefront Guest");
    expect(rows[0]!.customerPhone).toBe("+14045550199");
    expect(rows[0]!.customerLastName).toBeNull();
  });
});

describe("getUpcomingBookings", () => {
  it("clamps days to 14 (window end <= now + 14 days)", async () => {
    const now = new Date();
    await getUpcomingBookings(TENANT, now, 90, "UTC");
    const sqlArg = mockQueryRaw.mock.calls[0]![0] as Prisma.Sql;
    expect(sqlArg.values).toContain(TENANT);
    // Find the Date parameter that represents windowEnd.
    const dateValues = sqlArg.values.filter((v) => v instanceof Date) as Date[];
    const windowEnd = dateValues.find((d) => d > now);
    if (windowEnd) {
      const maxAllowed = new Date(now);
      maxAllowed.setDate(maxAllowed.getDate() + 14);
      expect(windowEnd.getTime()).toBeLessThanOrEqual(maxAllowed.getTime() + 60_000);
    }
  });

  it("starts the window at the provider's local now, since slots are wall-clock", async () => {
    // 2:00 PM Eastern (18:00Z) is stored-slot time 14:00Z.
    await getUpcomingBookings(TENANT, new Date("2026-10-23T18:00:00Z"), 7, "America/New_York");
    const sqlArg = mockQueryRaw.mock.calls[0]![0] as Prisma.Sql;
    expect(sqlArg.values).toContain("2026-10-23T14:00:00.000Z");
    expect(sqlArg.values).toContain("2026-10-30T14:00:00.000Z");
  });

  it("COALESCEs denormalized customer_name/phone in the booking SELECT", async () => {
    await getUpcomingBookings(TENANT, new Date(), 7, "America/New_York");
    const sqlArg = mockQueryRaw.mock.calls[0]![0] as Prisma.Sql;
    expect(sqlArg.sql).toContain("b.customer_name");
    expect(sqlArg.sql).toContain("b.customer_phone");
    expect(sqlArg.sql).toMatch(/COALESCE/i);
  });
});

describe("listRecentQuotes", () => {
  it("passes tenantId", async () => {
    await listRecentQuotes(TENANT, 5);
    const sqlArg = mockQueryRaw.mock.calls[0]![0] as Prisma.Sql;
    expect(sqlArg.values).toContain(TENANT);
  });

  it("clamps limit to 20", async () => {
    await listRecentQuotes(TENANT, 999);
    const sqlArg = mockQueryRaw.mock.calls[0]![0] as Prisma.Sql;
    expect(sqlArg.values).toContain(20);
  });

  it("returns empty array without querying when statusFilter has only invalid values", async () => {
    const result = await listRecentQuotes(TENANT, 5, ["invalid_status"]);
    expect(result).toEqual([]);
    expect(mockQueryRaw).not.toHaveBeenCalled();
  });
});

describe("listRecentInvoices", () => {
  it("passes tenantId", async () => {
    await listRecentInvoices(TENANT, 5);
    const sqlArg = mockQueryRaw.mock.calls[0]![0] as Prisma.Sql;
    expect(sqlArg.values).toContain(TENANT);
  });

  it("clamps limit to 20", async () => {
    await listRecentInvoices(TENANT, 999);
    const sqlArg = mockQueryRaw.mock.calls[0]![0] as Prisma.Sql;
    expect(sqlArg.values).toContain(20);
  });
});

describe("getServiceMenu", () => {
  it("passes tenantId in both queries", async () => {
    await getServiceMenu(TENANT);
    expect(mockQueryRaw).toHaveBeenCalledTimes(2);
    for (const call of mockQueryRaw.mock.calls) {
      expect((call[0] as Prisma.Sql).values).toContain(TENANT);
    }
  });
});

describe("getRecurringAvailability", () => {
  it("passes tenantId", async () => {
    await getRecurringAvailability(TENANT);
    const sqlArg = mockQueryRaw.mock.calls[0]![0] as Prisma.Sql;
    expect(sqlArg.values).toContain(TENANT);
  });

  it("converts UTC time-of-day Date to HH:MM string", async () => {
    const fakeStart = new Date(Date.UTC(1970, 0, 1, 9, 0, 0));
    const fakeEnd = new Date(Date.UTC(1970, 0, 1, 17, 30, 0));
    mockQueryRaw.mockResolvedValueOnce([
      { day_of_week: 1, start_time: fakeStart, end_time: fakeEnd, is_active: true },
    ]);
    const slots = await getRecurringAvailability(TENANT);
    expect(slots[0]!.startTime).toBe("09:00");
    expect(slots[0]!.endTime).toBe("17:30");
    expect(slots[0]!.dayOfWeek).toBe(1);
  });
});

describe("getCrewRoster", () => {
  it("passes tenantId", async () => {
    await getCrewRoster(TENANT);
    const sqlArg = mockQueryRaw.mock.calls[0]![0] as Prisma.Sql;
    expect(sqlArg.values).toContain(TENANT);
  });
});

describe("getEarningsSnapshot", () => {
  it("passes tenantId in both queries", async () => {
    const start = new Date("2026-05-01");
    const end = new Date("2026-05-31");
    await getEarningsSnapshot(TENANT, start, end);
    expect(mockQueryRaw).toHaveBeenCalledTimes(2);
    for (const call of mockQueryRaw.mock.calls) {
      expect((call[0] as Prisma.Sql).values).toContain(TENANT);
    }
  });

  it("returns zero-filled snapshot when queries return no rows", async () => {
    const snap = await getEarningsSnapshot(TENANT, new Date(), new Date());
    expect(snap.bookingsCompleted).toBe(0);
    expect(snap.grossCents).toBe(0);
    expect(snap.invoicesPaidCount).toBe(0);
  });
});

describe("lookupCustomer", () => {
  it("queries by phone when phone is provided and includes tenantId", async () => {
    await lookupCustomer(TENANT, { phone: "+14045550101" });
    expect(mockQueryRaw).toHaveBeenCalled();
    const firstCall = mockQueryRaw.mock.calls[0]![0] as Prisma.Sql;
    expect(firstCall.values).toContain(TENANT);
    expect(firstCall.values).toContain("+14045550101");
  });

  it("miss: returns empty array when booking, actor, and CRM all miss", async () => {
    const result = await lookupCustomer(TENANT, { name: "nobody" });
    expect(result).toEqual([]);
    // Booking scoped query + actors name query + CRM name query (actors tenant
    // scoping only runs when actor rows exist, so 3 calls on a total miss).
    expect(mockQueryRaw.mock.calls.length).toBeGreaterThanOrEqual(3);
    const sqlTexts = mockQueryRaw.mock.calls.map(
      (c) => (c[0] as Prisma.Sql).sql,
    );
    expect(sqlTexts.some((s) => s.includes("scoped_customers") || s.includes("customer_profiles"))).toBe(true);
    expect(sqlTexts.some((s) => s.includes("comms.actors"))).toBe(true);
    expect(sqlTexts.some((s) => s.includes("public.customers"))).toBe(true);
  });

  it("booking hit: returns source=booking and does not fall through to CRM", async () => {
    mockQueryRaw.mockResolvedValueOnce([
      {
        customer_profile_id: "cp-1",
        user_id: "u-1",
        first_name: "Maya",
        last_name: "Patel",
        phone: "+14045550101",
        email: null,
        city: "Atlanta",
        state: "GA",
        bookings_count: 2,
        last_booking_at: new Date("2026-05-10"),
        last_invoice_status: "paid",
        client_note: null,
      },
    ]);
    const result = await lookupCustomer(TENANT, { phone: "+14045550101" });
    expect(result).toHaveLength(1);
    expect(result[0]!.source).toBe("booking");
    expect(result[0]!.firstName).toBe("Maya");
    // Only the booking query: no actors / CRM fallthrough.
    expect(mockQueryRaw).toHaveBeenCalledOnce();
  });

  it("CRM-only hit: falls through booking+actors miss to public.customers", async () => {
    // Booking name query → []; actors name query → []; CRM name query → hit
    mockQueryRaw
      .mockResolvedValueOnce([]) // booking scoped
      .mockResolvedValueOnce([]) // actors
      .mockResolvedValueOnce([
        {
          id: "crm-1",
          name: "Karen Nguyen",
          phone: "+14045550999",
          email: "karen@example.com",
          address_line1: "9 Pine Rd",
          city: "Decatur",
          state: "GA",
          zip: "30030",
          notes: "Gate code 1234",
        },
      ]);

    const result = await lookupCustomer(TENANT, { name: "Karen" });
    expect(result).toHaveLength(1);
    expect(result[0]!.source).toBe("crm");
    expect(result[0]!.crmCustomerId).toBe("crm-1");
    expect(result[0]!.email).toBe("karen@example.com");
    expect(result[0]!.addressLine1).toBe("9 Pine Rd");
    expect(result[0]!.firstName).toBe("Karen");
    expect(result[0]!.lastName).toBe("Nguyen");
    expect(result[0]!.clientNote).toBe("Gate code 1234");
    expect(result[0]!.bookingsWithThisProvider).toBe(0);

    const lastSql = mockQueryRaw.mock.calls.at(-1)![0] as Prisma.Sql;
    expect(lastSql.sql).toContain("public.customers");
    expect(lastSql.values).toContain(TENANT);
  });
});

describe("lookupCustomerFromActors", () => {
  const actorRow = {
    id: "actor-772",
    linked_user_id: null,
    first_name: null,
    last_name: null,
    phone_e164: "+17725551234",
    email: null,
  };

  it("matches national and E.164 numbers on the last 10 digits", async () => {
    mockQueryRaw
      .mockResolvedValueOnce([actorRow])
      .mockResolvedValueOnce([{ id: "cp-1" }]);

    const result = await lookupCustomerFromActors(TENANT, { phone: "7725551234" });
    expect(result).toHaveLength(1);
    expect(result[0]!.actorId).toBe("actor-772");
    expect(result[0]!.source).toBe("actor");

    const phoneSql = mockQueryRaw.mock.calls[0]![0] as Prisma.Sql;
    expect(phoneSql.sql).toMatch(/RIGHT/i);
    expect(phoneSql.values).toContain("7725551234");
  });

  it("resolves a unique phone fragment", async () => {
    mockQueryRaw
      .mockResolvedValueOnce([actorRow])
      .mockResolvedValueOnce([{ id: "cp-1" }]);

    const result = await lookupCustomerFromActors(TENANT, { phone: "772" });
    expect(result).toHaveLength(1);
    expect(result[0]!.phone).toBe("+17725551234");

    const phoneSql = mockQueryRaw.mock.calls[0]![0] as Prisma.Sql;
    expect(phoneSql.sql).toMatch(/LIKE/i);
    expect(phoneSql.values).toContain("%772%");
  });

  it("returns every tenant-scoped fragment hit so the caller can ask", async () => {
    mockQueryRaw
      .mockResolvedValueOnce([
        actorRow,
        { ...actorRow, id: "actor-773", phone_e164: "+17735551234" },
      ])
      .mockResolvedValueOnce([{ id: "cp-1" }])
      .mockResolvedValueOnce([{ id: "cp-2" }]);

    const result = await lookupCustomerFromActors(TENANT, { phone: "772" });
    expect(result).toHaveLength(2);
  });
});

describe("lookupCustomerFromCrm", () => {
  it("scopes CRM search by provider_profile_id and uses ILIKE", async () => {
    mockQueryRaw.mockResolvedValueOnce([]);
    await lookupCustomerFromCrm(TENANT, { name: "Patel" });
    expect(mockQueryRaw).toHaveBeenCalledOnce();
    const sqlArg = mockQueryRaw.mock.calls[0]![0] as Prisma.Sql;
    expect(sqlArg.values).toContain(TENANT);
    expect(sqlArg.values).toContain("%Patel%");
    expect(sqlArg.sql).toMatch(/ILIKE/i);
    expect(sqlArg.sql).toContain("public.customers");
  });

  // Tobin / Matt Porter, 2026-10-13: a dashboard job booked against a saved
  // CRM customer carries only bookings.customer_id. The CRM branch hardcoded
  // zero jobs, so the agent said "no jobs yet" a minute after the booking.
  it("counts jobs linked by bookings.customer_id and surfaces the open job", async () => {
    mockQueryRaw.mockResolvedValueOnce([
      {
        id: "crm-matt",
        name: "Matt Porter",
        phone: "+13361000001",
        email: null,
        address_line1: null,
        city: null,
        state: null,
        zip: null,
        notes: null,
        bookings_count: 1,
        last_booking_at: new Date("2026-10-14T09:00:00.000Z"),
        last_invoice_status: null,
        next_job_at: new Date("2026-10-14T09:00:00.000Z"),
        next_job_amount_cents: 10000,
        next_job_status: "accepted",
      },
    ]);
    const [hit] = await lookupCustomerFromCrm(TENANT, { name: "Matt Porter" });
    const sqlArg = mockQueryRaw.mock.calls[0]![0] as Prisma.Sql;
    expect(sqlArg.sql).toMatch(/b\.customer_id = c\.id/);
    expect(sqlArg.sql).toMatch(/i\.customer_id = c\.id/);
    expect(hit!.bookingsWithThisProvider).toBe(1);
    expect(hit!.lastBookingAt).toEqual(new Date("2026-10-14T09:00:00.000Z"));
    expect(hit!.nextJob).toEqual({
      scheduledAt: new Date("2026-10-14T09:00:00.000Z"),
      amountCents: 10000,
      status: "accepted",
    });
  });

  it("keeps a CRM contact with no linked jobs at zero", async () => {
    mockQueryRaw.mockResolvedValueOnce([
      {
        id: "crm-karen", name: "Karen", phone: null, email: null,
        address_line1: null, city: null, state: null, zip: null, notes: null,
        bookings_count: 0, last_booking_at: null, last_invoice_status: null,
        next_job_at: null, next_job_amount_cents: null, next_job_status: null,
      },
    ]);
    const [hit] = await lookupCustomerFromCrm(TENANT, { name: "Karen" });
    expect(hit!.bookingsWithThisProvider).toBe(0);
    expect(hit!.nextJob).toBeNull();
  });
});

describe("findExistingCustomerProfileId", () => {
  it("returns null when neither email nor phone is provided", async () => {
    const result = await findExistingCustomerProfileId({});
    expect(result).toBeNull();
    expect(mockQueryRaw).not.toHaveBeenCalled();
  });

  it("looks up existing profile by email/phone without minting", async () => {
    mockQueryRaw.mockResolvedValueOnce([{ id: "cp-1" }]);
    const result = await findExistingCustomerProfileId({
      email: "priya@example.com",
      phone: "+1 (404) 555-0101",
    });
    expect(result).toBe("cp-1");
    const sqlArg = mockQueryRaw.mock.calls[0]![0] as Prisma.Sql;
    expect(sqlArg.sql).toContain("customer_profiles");
    expect(sqlArg.values).toContain("priya@example.com");
    expect(sqlArg.values).toContain("+14045550101");
  });
});

describe("getNextActiveBookingForCustomer", () => {
  const CUSTOMER_PROFILE_ID = "bbbbbbbb-0000-0000-0000-000000000002";
  const CRM_CUSTOMER_ID = "cccccccc-0000-0000-0000-000000000003";

  it("filters by both tenantId and customerProfileId as bound parameters", async () => {
    await getNextActiveBookingForCustomer(TENANT, {
      customerProfileId: CUSTOMER_PROFILE_ID,
    });
    expect(mockQueryRaw).toHaveBeenCalledOnce();
    const sqlArg = mockQueryRaw.mock.calls[0]![0] as Prisma.Sql;
    expect(sqlArg.values).toContain(TENANT);
    expect(sqlArg.values).toContain(CUSTOMER_PROFILE_ID);
    // Guard against ever losing the customer scope; this is the exact
    // filter that fixes the cross-customer booking misattribution bug.
    expect(sqlArg.sql).toContain("b.customer_profile_id");
  });

  it("matches a CRM id, name, or phone too, so agent-created jobs are findable", async () => {
    await getNextActiveBookingForCustomer(TENANT, {
      customerProfileId: null,
      crmCustomerId: CRM_CUSTOMER_ID,
      phone: "(404) 555-0101",
      name: "Avery Hollis",
    });
    const sqlArg = mockQueryRaw.mock.calls[0]![0] as Prisma.Sql;
    expect(sqlArg.sql).toContain("b.customer_id");
    expect(sqlArg.sql).toContain("b.customer_name ILIKE");
    expect(sqlArg.values).toContain(CRM_CUSTOMER_ID);
    // Phones are stored inconsistently, so only the last 10 digits are compared.
    expect(sqlArg.values).toContain("4045550101");
    expect(sqlArg.values).toContain("%Avery Hollis%");
  });

  it("never runs an unscoped query when the customer has no identifiers", async () => {
    const result = await getNextActiveBookingForCustomer(TENANT, {
      customerProfileId: null,
      crmCustomerId: null,
      phone: null,
      name: null,
    });
    expect(result).toBeNull();
    expect(mockQueryRaw).not.toHaveBeenCalled();
  });

  it("returns null when the customer has no accepted/in_progress booking", async () => {
    mockQueryRaw.mockResolvedValueOnce([]);
    const result = await getNextActiveBookingForCustomer(TENANT, {
      customerProfileId: CUSTOMER_PROFILE_ID,
    });
    expect(result).toBeNull();
  });

  it("maps the matched row to the expected shape", async () => {
    const scheduledAt = new Date("2026-07-10T14:00:00Z");
    mockQueryRaw.mockResolvedValueOnce([
      { id: "booking-1", customer_first_name: "Karen", scheduled_at: scheduledAt },
    ]);
    const result = await getNextActiveBookingForCustomer(TENANT, {
      customerProfileId: CUSTOMER_PROFILE_ID,
    });
    expect(result).toEqual({
      id: "booking-1",
      customerFirstName: "Karen",
      scheduledAt,
    });
  });
});

describe("getCrewNextActiveBooking", () => {
  const ACTOR = "cccccccc-0000-0000-0000-000000000099";
  const CREW_MEMBER = "dddddddd-0000-0000-0000-000000000001";
  const BOOKING = "eeeeeeee-0000-0000-0000-000000000001";

  it("returns not_found when actor has no phone", async () => {
    mockQueryRaw.mockResolvedValueOnce([{ phone_e164: null }]);
    const result = await getCrewNextActiveBooking(TENANT, ACTOR);
    expect(result).toEqual({ status: "not_found", reason: "no_actor_phone" });
  });

  it("returns not_found when no matching public.crew_members row", async () => {
    mockQueryRaw
      .mockResolvedValueOnce([{ phone_e164: "+14045550201" }])
      .mockResolvedValueOnce([]);
    const result = await getCrewNextActiveBooking(TENANT, ACTOR);
    expect(result).toEqual({ status: "not_found", reason: "no_crew_member" });
  });

  it("returns booking when a single open dispatch has booking_id", async () => {
    const scheduledAt = new Date("2026-07-12T14:00:00Z");
    mockQueryRaw
      .mockResolvedValueOnce([{ phone_e164: "+14045550201" }])
      .mockResolvedValueOnce([{ id: CREW_MEMBER }])
      .mockResolvedValueOnce([
        {
          id: "dispatch-1",
          booking_id: BOOKING,
          client_first_name: "Karen",
          scheduled_at: scheduledAt,
        },
      ]);

    const result = await getCrewNextActiveBooking(TENANT, ACTOR);
    expect(result).toEqual({
      status: "booking",
      bookingId: BOOKING,
      customerFirstName: "Karen",
      scheduledAt,
      dispatchId: "dispatch-1",
      crewMemberId: CREW_MEMBER,
    });
  });

  it("returns ambiguous when open dispatches point at different bookings", async () => {
    const t1 = new Date("2026-07-12T14:00:00Z");
    const t2 = new Date("2026-07-12T16:00:00Z");
    mockQueryRaw
      .mockResolvedValueOnce([{ phone_e164: "+14045550201" }])
      .mockResolvedValueOnce([{ id: CREW_MEMBER }])
      .mockResolvedValueOnce([
        {
          id: "dispatch-1",
          booking_id: BOOKING,
          client_first_name: "Karen",
          scheduled_at: t1,
        },
        {
          id: "dispatch-2",
          booking_id: "eeeeeeee-0000-0000-0000-000000000002",
          client_first_name: "Sam",
          scheduled_at: t2,
        },
      ]);

    const result = await getCrewNextActiveBooking(TENANT, ACTOR);
    expect(result.status).toBe("ambiguous");
    if (result.status === "ambiguous") {
      expect(result.options).toHaveLength(2);
      expect(result.crewMemberId).toBe(CREW_MEMBER);
    }
  });

  it("returns dispatch_only when open dispatches have no booking_id", async () => {
    const scheduledAt = new Date("2026-07-12T14:00:00Z");
    mockQueryRaw
      .mockResolvedValueOnce([{ phone_e164: "+14045550201" }])
      .mockResolvedValueOnce([{ id: CREW_MEMBER }])
      .mockResolvedValueOnce([
        {
          id: "dispatch-1",
          booking_id: null,
          client_first_name: "Pat",
          scheduled_at: scheduledAt,
        },
      ]);

    const result = await getCrewNextActiveBooking(TENANT, ACTOR);
    expect(result).toEqual({
      status: "dispatch_only",
      dispatchId: "dispatch-1",
      customerFirstName: "Pat",
      scheduledAt,
      crewMemberId: CREW_MEMBER,
    });
  });

  it("scopes crew_members and crew_dispatches queries to tenantId", async () => {
    mockQueryRaw
      .mockResolvedValueOnce([{ phone_e164: "+14045550201" }])
      .mockResolvedValueOnce([{ id: CREW_MEMBER }])
      .mockResolvedValueOnce([]);

    await getCrewNextActiveBooking(TENANT, ACTOR);
    const memberSql = mockQueryRaw.mock.calls[1]![0] as Prisma.Sql;
    const dispatchSql = mockQueryRaw.mock.calls[2]![0] as Prisma.Sql;
    expect(memberSql.values).toContain(TENANT);
    expect(dispatchSql.values).toContain(TENANT);
    expect(dispatchSql.values).toContain(CREW_MEMBER);
    expect(dispatchSql.sql).toContain("crew_job_status");
  });
});

describe("resolvePublicCrewMemberId", () => {
  const ACTOR = "cccccccc-0000-0000-0000-000000000099";

  it("returns null when no phone match", async () => {
    mockQueryRaw
      .mockResolvedValueOnce([{ phone_e164: "+14045550201" }])
      .mockResolvedValueOnce([]);
    expect(await resolvePublicCrewMemberId(TENANT, ACTOR)).toBeNull();
  });

  it("returns crew member id on phone match", async () => {
    mockQueryRaw
      .mockResolvedValueOnce([{ phone_e164: "+14045550201" }])
      .mockResolvedValueOnce([{ id: "crew-1" }]);
    expect(await resolvePublicCrewMemberId(TENANT, ACTOR)).toBe("crew-1");
  });
});
