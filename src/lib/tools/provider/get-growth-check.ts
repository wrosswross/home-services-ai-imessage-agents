import { createTool } from "@inngest/agent-kit";
import { z } from "zod";

import { requireCtx } from "@/lib/context";
import {
  GROWTH_LAPSE_DAYS,
  GROWTH_PROFILE_GAP_LABELS,
  GROWTH_REVIEW_WINDOW_DAYS,
  rankGrowthMoves,
  type GrowthMoveId,
} from "@/lib/growth/growth-moves";
import { getGrowthData, listJobsNeverAskedForReview } from "@/lib/provider/growth-data";
import { appNavPath } from "@/lib/village/app-nav";

/** The action Vinny can take this turn for each move. */
const DO_NOW: Record<GrowthMoveId, string> = {
  publish_booking_page:
    `Tell them the page is not live. They publish it in the Village app under ${appNavPath("bookingPage")}.`,
  ask_for_reviews:
    "Name the customers from the jobs listed below and ask which to send to (\"Ask Dana, Marcus and Pat?\"). After they say yes, call send_review_request once per job with its bookingId. Never send more than one without naming them first.",
  // draft_seasonal_outreach picks its own list (email only, by category), so
  // it is not used here: the owner sends a check-in to the people named.
  win_back_past_customers:
    "Name the past customers listed above and offer a short, personal check-in text in the owner's voice that they send themselves (copy and paste). Only people who hired them before, never a blast.",
  share_link_and_qr:
    "Offer send_booking_page_kit: it texts them their link plus the QR image with where to use each.",
  fill_profile_gaps:
    `Name what is missing. They add it in the Village app under ${appNavPath("bookingPage")}.`,
  publish_instant_quote:
    `They can turn on an instant quote form in the Village app: ${appNavPath("instantQuoteForm")}, then the Instant quote form card at the top (pick the trade, set prices, tap Turn on instant quotes).`,
  turn_on_referrals:
    `They can turn on referral credit in the Village app under ${appNavPath("bookingPageReferral")}.`,
  post_in_neighborhood_groups:
    "Offer a ready-to-paste Nextdoor or Facebook group post in their voice: what they do, where, one real price from get_service_menu, and the booking link. Under 80 words, no hashtags.",
};

// Booking times are stored as wall-clock UTC digits, so read the UTC date.
const JOB_DAY = new Intl.DateTimeFormat("en-US", { timeZone: "UTC", month: "short", day: "numeric" });

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

function money(cents: number): string {
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: 0,
    maximumFractionDigits: 0,
  }).format(cents / 100);
}

export const getGrowthCheck = createTool({
  name: "get_growth_check",
  description:
    "Call this first whenever the owner asks how to grow, get more customers or jobs, or market their business. " +
    "Returns their own numbers (booking page views, new bookings and leads, review requests vs reviews, finished jobs never asked for a review, past customers gone quiet, booking page gaps, instant quote form, referral credit), " +
    "their booking link and QR, and ranked moves with what you can do now. Read only.",
  parameters: z.object({}),
  handler: async (_input, _opts): Promise<string> => {
    const ctx = requireCtx();
    // Owner only. compose already limits this to provider_dm + provider; fail
    // closed if a future registry change ever widens it.
    if (ctx.mode !== "provider_dm" || ctx.role !== "provider") {
      return "FAILED: growth check is only available to the business owner.";
    }

    const data = await getGrowthData(ctx.tenantId);
    if (!data) return "FAILED: could not load this business.";
    const s = data.signals;
    const moves = rankGrowthMoves(s);

    const unasked = moves.some((m) => m.id === "ask_for_reviews")
      ? await listJobsNeverAskedForReview(ctx.tenantId, 5)
      : [];

    const lines: string[] = [
      `Growth check for ${data.businessName}. Use only these numbers.`,
      data.bookingUrl
        ? `Booking page: live. Link ${data.bookingUrl} . QR image ${data.qrImageUrl}`
        : "Booking page: not live yet.",
      `Last 30 days: ${plural(s.pageViews30d, "booking page view")}, ${plural(s.newBookings30d, "new booking")}, ${plural(s.newLeads30d, "new lead")}.`,
      `Reviews, last ${GROWTH_REVIEW_WINDOW_DAYS} days: ${plural(s.reviewRequestsSent90d, "Village review link")} sent, ${s.reviewRequestsAnswered90d} answered, ${plural(s.reviewsReceived90d, "new review")}. ${plural(s.totalReviews, "review")} total. ${plural(s.completedJobsWithoutReviewRequest90d, "finished job")} never asked.`,
      `Past customers with no job in ${GROWTH_LAPSE_DAYS}+ days: ${s.lapsedCustomers}${data.lapsedCustomerNames.length ? ` (newest first: ${data.lapsedCustomerNames.join(", ")})` : ""}.`,
      s.profileGaps.length
        ? `Missing from booking page: ${s.profileGaps.map((g) => GROWTH_PROFILE_GAP_LABELS[g]).join(", ")}.`
        : "Booking page has a logo, priced services, hours, service area, headline, description, and work photos.",
      `Instant quote form: ${s.instantQuotePublished ? `published (${data.instantQuoteUrl})` : "not published"}.`,
      `Referral credit: ${s.referralEnabled ? `on, ${money(data.referralCreditCents)}` : "off"}.`,
      "",
      "Ranked moves. Lead with the first one or two, using the numbers above, then offer to do one now:",
      ...moves.map((m, i) => `${i + 1}. ${m.id}: ${m.why} Do now: ${DO_NOW[m.id]}`),
    ];

    if (unasked.length) {
      lines.push(
        "",
        "Finished jobs never asked for a review (newest first):",
        ...unasked.map(
          (j) =>
            `- bookingId=${j.bookingId} ${j.customerName ?? "Customer"}${j.serviceName ? `, ${j.serviceName}` : ""}, ${JOB_DAY.format(j.scheduledAt)}`,
        ),
      );
    }

    return lines.join("\n");
  },
});
