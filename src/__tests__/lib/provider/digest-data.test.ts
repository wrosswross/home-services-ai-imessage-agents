// The wall-clock day window.
//
// "Today" is the provider's own calendar date (picked in their zone), not the
// UTC date. Job slots are stored as wall-clock UTC digits (a 9pm job is
// `21:00Z`, see scheduling/wall-clock.ts), so the window over them is that
// date's 00:00Z to the next 00:00Z. The older zone-shifted window put a 6am
// Pacific job on the previous day.
//
// These tests exercise getDailyDigestData end-to-end (mocking only the
// Prisma boundary) so the fix is pinned against the real WHERE-clause
// semantics: scheduled_at >= dayStart AND scheduled_at < dayEnd.

import { describe, it, expect, vi, beforeEach } from "vitest";
import { Prisma } from "@prisma/client";

const mockQueryRaw = vi.hoisted(() => vi.fn());
const mockFindUniqueProviderPreferences = vi.hoisted(() =>
  vi.fn().mockResolvedValue(null),
);
const mockMessageCount = vi.hoisted(() => vi.fn().mockResolvedValue(0));
const mockMessageFindMany = vi.hoisted(() => vi.fn().mockResolvedValue([]));

const mockInboxTaskFindMany = vi.hoisted(() => vi.fn().mockResolvedValue([]));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    $queryRaw: mockQueryRaw,
    providerPreferences: { findUnique: mockFindUniqueProviderPreferences },
    message: { count: mockMessageCount, findMany: mockMessageFindMany },
    inboxTask: { findMany: mockInboxTaskFindMany },
  },
}));

import { getDailyDigestData } from "@/lib/provider/digest-data";

const TENANT = "11111111-1111-4111-8111-111111111111";
const LA_TZ = "America/Los_Angeles";

type FakeBooking = {
  scheduled_at: string; // ISO
  service_name: string | null;
  customer_first_name: string | null;
  customer_last_name: string | null;
  address_line_1: string;
  city: string;
  state: string;
  status: string;
};

/**
 * Stands in for Postgres: applies the exact same predicate as
 * fetchTodaysJobs' WHERE clause (scheduled_at >= start AND < end AND status
 * <> cancelled) against an in-memory fixture, using the bound ISO-string
 * params the real code passed to Prisma.sql. This lets the test exercise the
 * production day-boundary computation (getProviderTimezone +
 * wallClockTodayWindow) without a live database.
 */
function queryRawFilteringTodaysJobs(bookings: FakeBooking[]) {
  return vi.fn().mockImplementation(async (query: Prisma.Sql) => {
    // Only the "today's jobs" query selects address_line_1; the other
    // digest queries (quotes/invoices/lifetime-completed/booking-url) don't.
    if (!query.sql.includes("address_line_1")) return [];

    const isoParams = query.values.filter(
      (v): v is string => typeof v === "string" && !Number.isNaN(Date.parse(v)),
    );
    const [dayStartStr, dayEndStr] = isoParams.slice(-2);
    const startMs = new Date(dayStartStr!).getTime();
    const endMs = new Date(dayEndStr!).getTime();

    return bookings.filter((b) => {
      const t = new Date(b.scheduled_at).getTime();
      return t >= startMs && t < endMs && b.status !== "cancelled";
    });
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mockFindUniqueProviderPreferences.mockResolvedValue(null);
  mockMessageCount.mockResolvedValue(0);
  mockMessageFindMany.mockResolvedValue([]);
  mockInboxTaskFindMany.mockResolvedValue([]);
});

const job = (scheduledAt: string, firstName: string): FakeBooking => ({
  scheduled_at: scheduledAt,
  service_name: "Lawn care",
  customer_first_name: firstName,
  customer_last_name: "Chen",
  address_line_1: "12 Oak St",
  city: "Los Angeles",
  state: "CA",
  status: "confirmed",
});

describe("getDailyDigestData: wall-clock 'today' window", () => {
  it("includes a 6am Pacific job on its own day (stored 06:00Z)", async () => {
    mockFindUniqueProviderPreferences.mockResolvedValue({ quietHoursTimezone: LA_TZ });
    mockQueryRaw.mockImplementation(
      queryRawFilteringTodaysJobs([job("2026-07-16T06:00:00.000Z", "Sarah")]),
    );

    // 5am PDT on July 16 (12:00Z). The old window started at 07:00Z.
    const data = await getDailyDigestData(TENANT, new Date("2026-07-16T12:00:00.000Z"));

    expect(data.todaysJobs).toHaveLength(1);
    expect(data.todaysJobs[0]?.customerName).toBe("Sarah Chen");
  });

  it("keeps a 9pm Pacific job (stored 21:00Z) on today, not tomorrow", async () => {
    mockFindUniqueProviderPreferences.mockResolvedValue({ quietHoursTimezone: LA_TZ });
    mockQueryRaw.mockImplementation(
      queryRawFilteringTodaysJobs([
        job("2026-07-16T10:00:00.000Z", "Mike"),
        job("2026-07-16T21:00:00.000Z", "Sarah"),
      ]),
    );

    const data = await getDailyDigestData(TENANT, new Date("2026-07-16T20:00:00.000Z"));

    expect(data.todaysJobs.map((j) => j.customerName)).toEqual(["Mike Chen", "Sarah Chen"]);
  });

  it("at 11:30pm Friday Pacific (06:30Z Saturday) still reads Friday's book", async () => {
    mockFindUniqueProviderPreferences.mockResolvedValue({ quietHoursTimezone: LA_TZ });
    mockQueryRaw.mockImplementation(
      queryRawFilteringTodaysJobs([
        job("2026-10-23T06:00:00.000Z", "Friday"),
        job("2026-10-24T06:00:00.000Z", "Saturday"),
      ]),
    );

    const data = await getDailyDigestData(TENANT, new Date("2026-10-24T06:30:00.000Z"));

    expect(data.todaysJobs.map((j) => j.customerName)).toEqual(["Friday Chen"]);
  });

  it("excludes a job scheduled for a different local day", async () => {
    mockFindUniqueProviderPreferences.mockResolvedValue({ quietHoursTimezone: LA_TZ });
    mockQueryRaw.mockImplementation(
      queryRawFilteringTodaysJobs([
        job("2026-07-15T23:00:00.000Z", "Yesterday"),
        job("2026-07-17T00:00:00.000Z", "Tomorrow"),
      ]),
    );

    const data = await getDailyDigestData(TENANT, new Date("2026-07-16T20:00:00.000Z"));

    expect(data.todaysJobs).toHaveLength(0);
  });

  it("Eastern (default zone) keeps the same date and an 11pm job", async () => {
    mockFindUniqueProviderPreferences.mockResolvedValue(null);
    mockQueryRaw.mockImplementation(
      queryRawFilteringTodaysJobs([
        job("2026-07-16T07:00:00.000Z", "Early"),
        job("2026-07-16T23:00:00.000Z", "Late"),
        job("2026-07-17T07:00:00.000Z", "Next"),
      ]),
    );

    // 11:30pm EDT on July 16 (03:30Z July 17).
    const data = await getDailyDigestData(TENANT, new Date("2026-07-17T03:30:00.000Z"));

    expect(data.todaysJobs.map((j) => j.customerName)).toEqual(["Early Chen", "Late Chen"]);
  });

  it("keeps the real-instant local midnight for quote and invoice cutoffs (sent_at is a real instant)", async () => {
    mockFindUniqueProviderPreferences.mockResolvedValue({ quietHoursTimezone: LA_TZ });
    mockQueryRaw.mockResolvedValue([]);

    await getDailyDigestData(TENANT, new Date("2026-07-16T20:00:00.000Z"));

    const calls = mockQueryRaw.mock.calls.map((c) => c[0] as Prisma.Sql);
    const quotes = calls.find((q) => q.sql.includes("FROM public.quotes"));
    const invoices = calls.find((q) => q.sql.includes("FROM public.invoices"));
    const todays = calls.find((q) => q.sql.includes("address_line_1"));
    // Midnight PDT July 16 as a real instant.
    expect(quotes?.values).toContain("2026-07-16T07:00:00.000Z");
    expect(invoices?.values).toContain("2026-07-16T07:00:00.000Z");
    // Job slots use the wall-clock window.
    expect(todays?.values).toEqual(
      expect.arrayContaining(["2026-07-16T00:00:00.000Z", "2026-07-17T00:00:00.000Z"]),
    );
  });
});
