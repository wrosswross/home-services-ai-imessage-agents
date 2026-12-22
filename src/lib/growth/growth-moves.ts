/**
 * Pure ranking for "how do I get more customers?". Takes the owner's own
 * numbers and returns the moves worth making first, each with a reason built
 * from those numbers. The records side keeps the same table in
 * village/src/lib/growth/growth-moves.ts (behind the Claude connector), so
 * Vinny and Claude give the same answer; change both together.
 */

export const GROWTH_VIEWS_WINDOW_DAYS = 30;
export const GROWTH_REVIEW_WINDOW_DAYS = 90;
export const GROWTH_LAPSE_DAYS = 90;

/**
 * Bookings that count as a real job: the app's FORM_BOOKED_STATUSES. Quotes,
 * requested (including expired storefront holds), disputed, and cancelled
 * bookings never count.
 */
export const GROWTH_JOB_STATUSES = [
  "accepted",
  "escrow_funded",
  "in_progress",
  "completed",
  "confirmed",
  "paid_out",
] as const;

/** Finished jobs, the ones worth a review ask. */
export const GROWTH_FINISHED_JOB_STATUSES = ["completed", "confirmed", "paid_out"] as const;

/** Trades with an instant quote quiz (the records side's TRADE_LANDING_SLUGS). */
export const GROWTH_QUIZ_TRADES = [
  "pressure-washing",
  "auto-detailing",
  "junk-hauling",
  "landscaping",
] as const;

export type GrowthProfileGap =
  | "logo"
  | "services_with_prices"
  | "hours"
  | "service_area"
  | "headline"
  | "description"
  | "work_photos";

export const GROWTH_PROFILE_GAP_LABELS: Record<GrowthProfileGap, string> = {
  logo: "logo",
  services_with_prices: "services with prices",
  hours: "hours",
  service_area: "service area",
  headline: "headline",
  description: "description",
  work_photos: "before and after photos",
};

/** Gaps that change whether a stranger books, not just how the page looks. */
const HEAVY_GAPS: ReadonlySet<GrowthProfileGap> = new Set([
  "services_with_prices",
  "work_photos",
  "logo",
  "hours",
]);

export type GrowthSignals = {
  bookingPageLive: boolean;
  pageViews30d: number;
  newBookings30d: number;
  newLeads30d: number;
  reviewRequestsSent90d: number;
  reviewRequestsAnswered90d: number;
  reviewsReceived90d: number;
  totalReviews: number;
  completedJobsWithoutReviewRequest90d: number;
  lapsedCustomers: number;
  profileGaps: GrowthProfileGap[];
  instantQuotePublished: boolean;
  referralEnabled: boolean;
};

export type GrowthMoveId =
  | "publish_booking_page"
  | "ask_for_reviews"
  | "win_back_past_customers"
  | "share_link_and_qr"
  | "fill_profile_gaps"
  | "publish_instant_quote"
  | "turn_on_referrals"
  | "post_in_neighborhood_groups";

export type GrowthMove = { id: GrowthMoveId; why: string };

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** Highest-leverage first. The neighborhood post is always last, as a fallback. */
export function rankGrowthMoves(s: GrowthSignals): GrowthMove[] {
  if (!s.bookingPageLive) {
    return [
      {
        id: "publish_booking_page",
        why: "Your booking page is not live yet, so there is no link or QR code to share.",
      },
      ...(s.completedJobsWithoutReviewRequest90d > 0
        ? [
            {
              id: "ask_for_reviews" as const,
              why: `${plural(s.completedJobsWithoutReviewRequest90d, "finished job")} in the last ${GROWTH_REVIEW_WINDOW_DAYS} days never got a review request.`,
            },
          ]
        : []),
    ];
  }

  const scored: Array<GrowthMove & { score: number }> = [];

  if (s.completedJobsWithoutReviewRequest90d > 0) {
    const n = s.completedJobsWithoutReviewRequest90d;
    scored.push({
      id: "ask_for_reviews",
      score: 50 + Math.min(n, 10) * 3 + (s.totalReviews < 5 ? 15 : 0),
      why: `${plural(n, "finished job")} in the last ${GROWTH_REVIEW_WINDOW_DAYS} days never got a review request, and you have ${plural(s.totalReviews, "review")}.`,
    });
  }

  if (s.lapsedCustomers > 0) {
    scored.push({
      id: "win_back_past_customers",
      score: 40 + Math.min(s.lapsedCustomers, 20) * 2,
      why: `${plural(s.lapsedCustomers, "past customer")} ${s.lapsedCustomers === 1 ? "has" : "have"} not booked in ${GROWTH_LAPSE_DAYS}+ days.`,
    });
  }

  if (s.pageViews30d < 50) {
    scored.push({
      id: "share_link_and_qr",
      score: 45 + (s.pageViews30d < 10 ? 15 : 0),
      why: `Your booking page got ${plural(s.pageViews30d, "view")} in the last ${GROWTH_VIEWS_WINDOW_DAYS} days.`,
    });
  }

  if (s.profileGaps.length > 0) {
    const heavy = s.profileGaps.filter((g) => HEAVY_GAPS.has(g)).length;
    scored.push({
      id: "fill_profile_gaps",
      score: 25 + heavy * 10 + (s.profileGaps.length - heavy) * 3,
      why: `Your booking page is missing: ${s.profileGaps.map((g) => GROWTH_PROFILE_GAP_LABELS[g]).join(", ")}.`,
    });
  }

  if (!s.instantQuotePublished) {
    scored.push({
      id: "publish_instant_quote",
      score: 20,
      why: "No instant quote form is live, so people who want a price first have to wait on you.",
    });
  }

  if (!s.referralEnabled) {
    scored.push({
      id: "turn_on_referrals",
      score: 15,
      why: "Referral credit is off, so happy customers have no reason to pass your link along.",
    });
  }

  scored.sort((a, b) => b.score - a.score);
  return [
    ...scored.map(({ id, why }) => ({ id, why })),
    {
      id: "post_in_neighborhood_groups",
      why: "Nextdoor and neighborhood Facebook groups are free and full of people nearby asking for help.",
    },
  ];
}
