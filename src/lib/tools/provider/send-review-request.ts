import { createTool } from "@inngest/agent-kit";
import { z } from "zod";
import { Prisma } from "@prisma/client";

import { requireCtx } from "@/lib/context";
import { prisma } from "@/lib/prisma";
import { sendReviewRequest } from "@/lib/provider/send-review-request";

export const sendReviewRequestTool = createTool({
  name: "send_review_request",
  description:
    "Send a review request to a customer after a completed job. " +
    "Uses the provider's Settings destination: Village review page or an external review URL (Google, Yelp). " +
    "The customer gets a short thank-you plus a tap link, not a text form. " +
    "Village asks once per job and at most once per customer every 90 days; a skip says when they were last asked. " +
    "Provide bookingId or customerName. Do not guess a job.",
  parameters: z.object({
    bookingId: z.string().uuid().optional()
      .describe("Booking UUID. Prefer this when known."),
    customerName: z.string().optional()
      .describe("Customer name to look up among this provider's completed jobs. Used when bookingId is not provided."),
  }),
  handler: async (input, _opts): Promise<string> => {
    const ctx = requireCtx();

    const bookingId = typeof input.bookingId === "string" ? input.bookingId.trim() : "";
    const customerName = typeof input.customerName === "string" ? input.customerName.trim() : "";

    if (!bookingId && !customerName) {
      return "I need a booking id or the customer name to send a review request. Which completed job is this for?";
    }

    let resolvedBookingId = bookingId || undefined;

    if (!resolvedBookingId && customerName) {
      const bookings = await prisma.$queryRaw<Array<{ id: string }>>(Prisma.sql`
        SELECT b.id
        FROM public.bookings b
        LEFT JOIN public.customer_profiles cp ON cp.id = b.customer_profile_id
        LEFT JOIN public.users u ON u.id = cp.user_id
        WHERE b.provider_profile_id = ${ctx.tenantId}::uuid
          AND b.status = 'completed'
          AND (u.first_name || ' ' || u.last_name) ILIKE ${`%${customerName}%`}
        ORDER BY b.completed_at DESC NULLS LAST
        LIMIT 1
      `);
      resolvedBookingId = bookings[0]?.id;
      if (!resolvedBookingId) {
        return `I could not find a completed job for ${customerName}. Which job should I request a review for? Give me a booking id or a more specific name.`;
      }
    }

    if (!resolvedBookingId) {
      return "I need a booking id or the customer name to send a review request. Which completed job is this for?";
    }

    const result = await sendReviewRequest({
      tenantId: ctx.tenantId,
      bookingId: resolvedBookingId,
      ctx: {
        conversationId: ctx.conversationId,
        mode: ctx.mode,
        channel: ctx.channel,
        actorId: ctx.actorId,
      },
    });

    switch (result.status) {
      case "sent":
        return `Review request accepted for delivery via ${result.channel === "email" ? "email" : "text"}.`;
      case "skipped":
        if (result.reason === "already_requested_for_job") {
          return "Skipped: a review was already requested for this job. I did not send another.";
        }
        return `Skipped: asked recently. ${result.notice ?? "This customer was asked for a review in the last 90 days."} I did not send another.`;
      case "no_review_url":
        return `Not sent. ${result.notice ?? "No working external review link is saved."} Switch the destination to Village reviews in Settings, or tell me your Google or Yelp link.`;
      case "no_customer_contact":
        return `Not sent. ${result.notice ?? "I could not find a phone number or email for this customer."}`;
      case "blocked":
        if (result.reason === "plan_not_included") {
          // Free account: the owner can upgrade from the text itself.
          return `Not sent. ${result.notice ?? "Review requests are part of Lite and Pro."} Offer Lite with get_billing_link (action lite).`;
        }
        return `Not sent. ${result.notice ?? "Review requests are blocked by your settings."}`;
      case "suppressed":
        return `Not sent. ${result.notice ?? "This customer opted out."} Use manage_suppression to review.`;
      case "failed":
        return `Review request failed: ${result.reason ?? "unknown error"}. Please try again.`;
      default:
        return "Review request could not be sent.";
    }
  },
});
