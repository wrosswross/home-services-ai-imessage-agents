import { beforeEach, describe, expect, it, vi } from "vitest";

const mockCtx = vi.hoisted(() => ({
  current: {
    tenantId: "tenant-A",
    conversationId: "conv-1",
    mode: "provider_dm",
    channel: "sms",
    actorId: "actor-owner",
    role: "provider",
    participants: [],
    scopedToProviderProfileId: null,
  } as Record<string, unknown>,
}));
const mockGetGrowthData = vi.hoisted(() => vi.fn());
const mockListUnasked = vi.hoisted(() => vi.fn());
const mockSendKit = vi.hoisted(() => vi.fn());

vi.mock("@/lib/context", () => ({ requireCtx: vi.fn(() => mockCtx.current) }));
vi.mock("@/lib/provider/growth-data", () => ({
  getGrowthData: mockGetGrowthData,
  listJobsNeverAskedForReview: mockListUnasked,
}));
vi.mock("@/lib/provider/send-booking-page-kit", () => ({ sendBookingPageKit: mockSendKit }));

import { getGrowthCheck } from "@/lib/tools/provider/get-growth-check";
import { sendBookingPageKitTool } from "@/lib/tools/provider/send-booking-page-kit";

type Handler = { handler: (i: unknown, o: unknown) => Promise<string> };
const growth = (getGrowthCheck as unknown as Handler).handler;
const kit = (sendBookingPageKitTool as unknown as Handler).handler;

const OWNER = { ...mockCtx.current };

// Realistic fixture: a pressure washer with a live page, few views, lots of
// finished jobs nobody asked to review, and a dozen quiet past customers.
const FIXTURE = {
  businessName: "Ridge Wash Co",
  bookingUrl: "https://village.example.com/s/ridge-wash",
  qrImageUrl: "https://village.example.com/api/qr/s/ridge-wash.png",
  instantQuoteUrl: null,
  referralCreditCents: 2000,
  lapsedCustomerNames: ["Marcus", "Dana", "Pat"],
  signals: {
    bookingPageLive: true,
    pageViews30d: 4,
    newBookings30d: 3,
    newLeads30d: 0,
    reviewRequestsSent90d: 1,
    reviewRequestsAnswered90d: 0,
    reviewsReceived90d: 0,
    totalReviews: 2,
    completedJobsWithoutReviewRequest90d: 9,
    lapsedCustomers: 12,
    profileGaps: ["description", "work_photos"],
    instantQuotePublished: false,
    referralEnabled: false,
  },
};

beforeEach(() => {
  vi.clearAllMocks();
  mockCtx.current = { ...OWNER };
  mockGetGrowthData.mockResolvedValue(FIXTURE);
  mockListUnasked.mockResolvedValue([
    {
      bookingId: "11111111-1111-4111-8111-111111111111",
      customerName: "Dana Kim",
      serviceName: "Driveway wash",
      scheduledAt: new Date("2026-10-14T14:30:00Z"),
    },
  ]);
});

describe("get_growth_check", () => {
  it("reads only the resolved tenant and leads with this owner's top moves", async () => {
    const out = await growth({}, null);
    expect(mockGetGrowthData).toHaveBeenCalledWith("tenant-A");
    expect(mockListUnasked).toHaveBeenCalledWith("tenant-A", 5);
    expect(out).toContain("Last 30 days: 4 booking page views, 3 new bookings, 0 new leads.");
    expect(out).toContain("9 finished jobs never asked");
    expect(out).toContain("(newest first: Marcus, Dana, Pat)");
    expect(out).toContain("Missing from booking page: description, before and after photos.");
    expect(out).toContain("Referral credit: off.");
    const ranked = out.split("\n").filter((l) => /^\d\. /.test(l));
    expect(ranked[0]).toMatch(/^1\. ask_for_reviews: .*Name the customers.*send_review_request/);
    expect(ranked[1]).toMatch(/^2\. win_back_past_customers: 12 past customers .*check-in text/);
    expect(ranked[1]).not.toContain("draft_seasonal_outreach");
    expect(ranked[2]).toMatch(/^3\. share_link_and_qr: .*send_booking_page_kit/);
    expect(ranked.at(-1)).toMatch(/post_in_neighborhood_groups/);
    expect(out).toContain("bookingId=11111111-1111-4111-8111-111111111111 Dana Kim, Driveway wash, Oct 14");
    expect(out).not.toMatch(/[–—]/);
  });

  it.each([
    ["crew_dm", "crew"],
    ["team_group", "provider"],
    ["customer_group", "provider"],
    ["customer_group", "homeowner"],
    ["parent_dm", "parent"],
    ["provider_dm", "crew"],
  ])("fails closed in %s for role %s", async (mode, role) => {
    mockCtx.current = { ...OWNER, mode, role };
    const out = await growth({}, null);
    expect(out).toMatch(/^FAILED/);
    expect(mockGetGrowthData).not.toHaveBeenCalled();
  });
});

describe("send_booking_page_kit", () => {
  it("sends only for the owner's own thread", async () => {
    mockSendKit.mockResolvedValue({
      status: "sent",
      bookingUrl: FIXTURE.bookingUrl,
      qrImageUrl: FIXTURE.qrImageUrl,
    });
    const out = await kit({}, null);
    expect(out).toMatch(/^OK:/);
    expect(mockSendKit).toHaveBeenCalledWith({
      tenantId: "tenant-A",
      actorId: "actor-owner",
      conversationId: "conv-1",
      channel: "sms",
    });
  });

  it.each([
    ["customer_group", "provider"],
    ["customer_group", "homeowner"],
    ["crew_dm", "crew"],
    ["team_group", "crew"],
    ["parent_dm", "parent"],
  ])("never sends in %s for role %s", async (mode, role) => {
    mockCtx.current = { ...OWNER, mode, role };
    const out = await kit({}, null);
    expect(out).toMatch(/^FAILED/);
    expect(mockSendKit).not.toHaveBeenCalled();
  });

  it("gives both links in app chat instead of texting", async () => {
    mockSendKit.mockResolvedValue({
      status: "not_sms",
      bookingUrl: FIXTURE.bookingUrl,
      qrImageUrl: FIXTURE.qrImageUrl,
    });
    const out = await kit({}, null);
    expect(out).toContain(FIXTURE.bookingUrl);
    expect(out).toContain(FIXTURE.qrImageUrl);
  });

  it("says plainly when the page is not live", async () => {
    mockSendKit.mockResolvedValue({ status: "not_live" });
    expect(await kit({}, null)).toMatch(/^FAILED: the booking page is not live/);
  });
});
