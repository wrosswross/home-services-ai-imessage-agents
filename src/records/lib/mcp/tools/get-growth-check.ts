import type { McpContext } from "@/records/lib/mcp/auth";
import { mcpError, mcpSuccess } from "@/records/lib/mcp/respond";
import { formatMoney } from "@/records/lib/format/money";
import { loadGrowthCheck } from "@/records/lib/growth/growth-check";
import {
  GROWTH_LAPSE_DAYS,
  GROWTH_PROFILE_GAP_LABELS,
  type GrowthMoveId,
} from "@/records/lib/growth/growth-moves";

/**
 * What Claude can do right now for each move. Claude cannot send review
 * requests or outreach itself, so those point at the owner's own send (the
 * Village app, or texting Vinny) with Claude doing the writing.
 */
const DO_NOW: Record<GrowthMoveId, string> = {
  publish_booking_page:
    "Tell them to finish and publish their booking page in the Village app (Booking page). Offer to write the headline and description with them.",
  ask_for_reviews:
    "Offer to list their recent finished jobs (list_jobs with a past date range) so they know who to ask. Review requests go out from the job in the Village app, or by texting Vinny 'ask for reviews'.",
  win_back_past_customers: `Call list_customers with lapseDays=${GROWTH_LAPSE_DAYS} and bookedBefore=true (so nobody who never hired them is on it) and offer a short, personal check-in text for each that the owner sends. Only past customers, never a blast.`,
  share_link_and_qr:
    "Give them the booking link and QR image. The QR goes on a yard sign or truck window, the link goes in an Instagram story link sticker and Nextdoor or Facebook neighborhood groups. Offer get_marketing_kit to design a door hanger or postcard.",
  fill_profile_gaps:
    "Name the missing pieces. They fix them in the Village app under Booking page. Offer to write the text parts now.",
  publish_instant_quote:
    "Point them to Get work, Forms in the Village app to publish an instant quote form, so visitors see a price before they book.",
  turn_on_referrals:
    "Tell them referral credit can be turned on in their booking page settings in the Village app.",
  post_in_neighborhood_groups:
    "Write a ready-to-paste Nextdoor or Facebook neighborhood group post in the owner's voice: what they do, the area, one price from list_services, and the booking link. Under 80 words, no hashtags.",
};

export async function getGrowthCheck(ctx: McpContext) {
  const check = await loadGrowthCheck(ctx.providerProfileId);
  if (!check) {
    return mcpError(
      "Provider profile not found for this account. Sign in to Village and finish provider setup.",
    );
  }
  const s = check.signals;
  const [first, second] = check.moves;
  const lead = [first, second].filter(Boolean).map((m) => m!.why);

  return mcpSuccess({
    summary: `${check.businessName}: ${s.pageViews30d} booking page views and ${s.newBookings30d} new bookings in the last 30 days. Top moves: ${lead.join(" ")}`,
    businessName: check.businessName,
    bookingPage: check.bookingPage
      ? {
          live: true,
          url: check.bookingPage.url,
          qrImageUrl: check.bookingPage.qrImageUrl,
          qrSvgUrl: check.bookingPage.qrSvgUrl,
        }
      : { live: false, url: null, qrImageUrl: null, qrSvgUrl: null },
    last30Days: {
      bookingPageViews: s.pageViews30d,
      newBookings: s.newBookings30d,
      newLeads: s.newLeads30d,
    },
    reviews: {
      windowDays: 90,
      requestsSent: s.reviewRequestsSent90d,
      requestsAnswered: s.reviewRequestsAnswered90d,
      reviewsReceived: s.reviewsReceived90d,
      totalReviews: s.totalReviews,
      finishedJobsNeverAsked: s.completedJobsWithoutReviewRequest90d,
    },
    lapsedCustomers: {
      lapseDays: GROWTH_LAPSE_DAYS,
      count: s.lapsedCustomers,
      firstNames: check.lapsedCustomerNames,
    },
    profileGaps: s.profileGaps.map((g) => GROWTH_PROFILE_GAP_LABELS[g]),
    instantQuote: { published: s.instantQuotePublished, url: check.instantQuoteUrl },
    referralCredit: {
      enabled: s.referralEnabled,
      amount: formatMoney(check.referralCreditCents, { cents: false }),
    },
    moves: check.moves.map((m, i) => ({
      rank: i + 1,
      id: m.id,
      why: m.why,
      doNow: DO_NOW[m.id],
    })),
  });
}
