import { describe, expect, it } from "vitest";

import { rankGrowthMoves, type GrowthSignals } from "@/lib/growth/growth-moves";

const base: GrowthSignals = {
  bookingPageLive: true,
  pageViews30d: 120,
  newBookings30d: 4,
  newLeads30d: 2,
  reviewRequestsSent90d: 3,
  reviewRequestsAnswered90d: 1,
  reviewsReceived90d: 1,
  totalReviews: 12,
  completedJobsWithoutReviewRequest90d: 0,
  lapsedCustomers: 0,
  profileGaps: [],
  instantQuotePublished: true,
  referralEnabled: true,
};

describe("rankGrowthMoves", () => {
  it("puts publishing first when the page is not live", () => {
    const moves = rankGrowthMoves({ ...base, bookingPageLive: false, pageViews30d: 0 });
    expect(moves[0]?.id).toBe("publish_booking_page");
    expect(moves.map((m) => m.id)).not.toContain("share_link_and_qr");
  });

  it("leads with unasked reviews and lapsed customers, using the owner's numbers", () => {
    const moves = rankGrowthMoves({
      ...base,
      pageViews30d: 3,
      totalReviews: 2,
      completedJobsWithoutReviewRequest90d: 9,
      lapsedCustomers: 14,
    });
    expect(moves.slice(0, 2).map((m) => m.id)).toEqual(["ask_for_reviews", "win_back_past_customers"]);
    expect(moves[0]?.why).toContain("9 finished jobs");
    expect(moves[0]?.why).toContain("2 reviews");
    expect(moves[1]?.why).toContain("14 past customers have not booked in 90+ days");
  });

  it("always ends with the neighborhood post as a fallback", () => {
    const moves = rankGrowthMoves(base);
    expect(moves).toHaveLength(1);
    expect(moves[0]?.id).toBe("post_in_neighborhood_groups");
  });

  it("uses no em dashes in any reason", () => {
    const moves = rankGrowthMoves({
      ...base,
      pageViews30d: 1,
      completedJobsWithoutReviewRequest90d: 1,
      lapsedCustomers: 1,
      profileGaps: ["logo", "work_photos"],
      instantQuotePublished: false,
      referralEnabled: false,
    });
    expect(moves).toHaveLength(7);
    for (const m of moves) expect(m.why).not.toMatch(/[–—]/);
    expect(moves.find((m) => m.id === "share_link_and_qr")?.why).toContain("1 view in");
  });
});
