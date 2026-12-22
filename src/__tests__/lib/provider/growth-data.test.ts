import { beforeEach, describe, expect, it, vi } from "vitest";

const mockQueryRaw = vi.hoisted(() => vi.fn());
const mockViews = vi.hoisted(() => vi.fn());

vi.mock("@/lib/prisma", () => ({ prisma: { $queryRaw: mockQueryRaw } }));
vi.mock("@/lib/provider/analytics-chart-data", () => ({ getStorefrontPageViewsDaily: mockViews }));

import { getGrowthData, listJobsNeverAskedForReview } from "@/lib/provider/growth-data";
import { getLiveBookingPage } from "@/lib/provider/live-booking-page";

const ROW = {
  business_name: "Ridge Wash Co",
  owner_first_name: "Jake",
  owner_last_name: "Ortiz",
  slug: "ridge-wash",
  storefront_enabled: true,
  is_publicly_visible: true,
  is_minor: false,
  parent_link_status: null,
  has_logo: true,
  has_headline: true,
  has_description: false,
  service_area_zip_count: 2,
  referral_enabled: false,
  referral_credit_cents: 2000,
  new_bookings: 3,
  new_leads: 0,
  rr_sent: 1,
  rr_answered: 0,
  reviews_90d: 0,
  reviews_total: 2,
  unrequested_jobs: 9,
  priced_services: 3,
  hours_count: 5,
  location_count: 0,
  work_photo_count: 0,
  quiz_form_id: null,
};

function sqlText(call: unknown[]): { text: string; values: unknown[] } {
  const sql = call[0] as { strings?: string[]; values?: unknown[]; sql?: string };
  return { text: sql.sql ?? (sql.strings ?? []).join("?"), values: sql.values ?? [] };
}

beforeEach(() => {
  vi.clearAllMocks();
  mockViews.mockResolvedValue([
    { day: "2026-10-01", views: 3 },
    { day: "2026-10-02", views: 1 },
  ]);
});

describe("getGrowthData", () => {
  it("binds the tenant into every query and maps signals", async () => {
    mockQueryRaw
      .mockResolvedValueOnce([ROW])
      .mockResolvedValueOnce([{ lapsed_count: 12, first_names: ["Marcus", "Dana", "Pat"] }]);
    const data = await getGrowthData("tenant-A", new Date("2026-10-21T12:00:00Z"));

    expect(mockQueryRaw).toHaveBeenCalledTimes(2);
    for (const call of mockQueryRaw.mock.calls) {
      const { text, values } = sqlText(call);
      expect(values).toContain("tenant-A");
      expect(text).toMatch(/provider_profile_id = \?::uuid|pp\.id = \?::uuid/);
    }
    expect(mockViews).toHaveBeenCalledWith("tenant-A", expect.any(Object));

    expect(data?.signals).toMatchObject({
      bookingPageLive: true,
      pageViews30d: 4,
      completedJobsWithoutReviewRequest90d: 9,
      lapsedCustomers: 12,
      profileGaps: ["description", "work_photos"],
      referralEnabled: false,
    });
    expect(data?.bookingUrl).toBe("https://village.example.com/s/ridge-wash");
    expect(data?.qrImageUrl).toBe("https://village.example.com/api/qr/s/ridge-wash.png");
  });

  it("uses the real-job status set, customer reviews only, the quiz trade rule, and one grouped lapse query", async () => {
    mockQueryRaw
      .mockResolvedValueOnce([ROW])
      .mockResolvedValueOnce([{ lapsed_count: 0, first_names: null }]);
    await getGrowthData("tenant-A");
    const main = sqlText(mockQueryRaw.mock.calls[0]!);
    const flat = main.text.replace(/\s+/g, " ");
    expect(flat).toContain("b.status::text = ANY(?::text[]))::int AS new_bookings");
    expect(flat).toContain("r.direction = 'customer_to_provider'");
    expect(flat).toContain("v.snapshot -> 'quiz' ->> 'trade' = ANY(?::text[])");
    expect(flat).not.toContain("<> 'cancelled'");
    expect(main.values).toContainEqual([
      "accepted",
      "escrow_funded",
      "in_progress",
      "completed",
      "confirmed",
      "paid_out",
    ]);
    expect(main.values).toContainEqual(["completed", "confirmed", "paid_out"]);
    expect(main.values).toContainEqual(["pressure-washing", "auto-detailing", "junk-hauling", "landscaping"]);

    const lapse = sqlText(mockQueryRaw.mock.calls[1]!);
    const lapseFlat = lapse.text.replace(/\s+/g, " ");
    expect(lapseFlat).toContain(
      "SELECT COALESCE(b.customer_id, q.customer_id) AS customer_id, MAX(b.scheduled_at) AS last_at",
    );
    expect(lapseFlat).toContain("LEFT JOIN public.quotes q ON q.id = b.quote_id");
    expect(lapseFlat).toContain("GROUP BY 1");
    expect(lapseFlat).toContain("b.status::text = ANY(?::text[])");
    // No per-customer OR join or correlated subquery any more.
    expect(lapseFlat).not.toMatch(/\bOR\b|IN \(SELECT/);
    expect(lapse.values.filter((v) => v === "tenant-A")).toHaveLength(2);
  });

  it("hides the link and QR for a minor whose parent has not approved", async () => {
    mockQueryRaw
      .mockResolvedValueOnce([{ ...ROW, is_minor: true, parent_link_status: "pending" }])
      .mockResolvedValueOnce([{ lapsed_count: 0, first_names: null }]);
    const data = await getGrowthData("tenant-A");
    expect(data?.signals.bookingPageLive).toBe(false);
    expect(data?.bookingUrl).toBeNull();
    expect(data?.qrImageUrl).toBeNull();
  });

  it("returns null for an unknown tenant", async () => {
    mockQueryRaw.mockResolvedValueOnce([]);
    expect(await getGrowthData("tenant-X")).toBeNull();
  });
});

describe("review asks in the growth check", () => {
  it("leaves external asks out of the answered denominator and counts asked-recently skips as asked", async () => {
    mockQueryRaw.mockResolvedValueOnce([ROW]).mockResolvedValueOnce([]);
    await getGrowthData("tenant-A", new Date("2026-10-21T12:00:00Z"));
    const main = sqlText(mockQueryRaw.mock.calls[0]!);
    const text = main.text.replace(/\s+/g, " ");
    expect(text).toMatch(/rr\.status <> 'external'\)::int AS rr_sent/);
    expect(text).toContain("FROM comms.booking_communication_deliveries d");
    expect(text).toContain("d.control_id = 'reviewRequests'");
    expect(main.values).toContain("Not sent. This customer was already asked%");

    mockQueryRaw.mockReset().mockResolvedValueOnce([]);
    await listJobsNeverAskedForReview("tenant-A", 5, new Date("2026-10-21T12:00:00Z"));
    const list = sqlText(mockQueryRaw.mock.calls[0]!);
    expect(list.text).toContain("FROM comms.booking_communication_deliveries d");
    expect(list.values).toContain("Not sent. This customer was already asked%");
  });
});

describe("listJobsNeverAskedForReview / getLiveBookingPage", () => {
  it("scope to the tenant", async () => {
    mockQueryRaw.mockResolvedValueOnce([]);
    await listJobsNeverAskedForReview("tenant-A", 5);
    expect(sqlText(mockQueryRaw.mock.calls[0]!).values).toContain("tenant-A");

    mockQueryRaw.mockResolvedValueOnce([{ ...ROW, storefront_enabled: false }]);
    expect(await getLiveBookingPage("tenant-A")).toBeNull();
    expect(sqlText(mockQueryRaw.mock.calls[1]!).values).toContain("tenant-A");
  });
});
