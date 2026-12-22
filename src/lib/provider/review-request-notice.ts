// Tell the owner when a review request did not go out. Uses the two places
// the code already shows "didn't send" for a job: the job's Upcoming
// messages list (comms.booking_communication_deliveries, status skipped)
// and the ConversationEvent spine (job, invoice, and customer Activity,
// plus the agent briefing). Fail-soft: a notice never breaks the caller.

import { logger } from "@/lib/logger";
import { prisma } from "@/lib/prisma";
import { getProviderTimezone } from "@/lib/scheduling/timezone";

export const REVIEW_REQUEST_NOT_SENT_KIND = "review_request_not_sent";

/**
 * Stable start of the job-timeline reason for an asked-recently skip. The
 * growth check matches it to count the job as asked.
 */
export const ASKED_RECENTLY_TIMELINE_PREFIX = "Not sent. This customer was already asked";

export type ReviewNotSentCode =
  | "review_requests_off"
  | "review_requests_off_for_customer"
  | "missing_review_url"
  | "invalid_review_url"
  | "no_customer_contact"
  | "no_email_for_email_preference"
  | "no_phone_for_sms_preference"
  | "suppressed_sms"
  | "suppressed_email"
  | "messaging_off"
  | "asked_recently"
  | "send_failed";

/** Map a queued send's cancel reason (outbound queue) to the owner notice. */
export function queueCancelCode(reason: string | undefined): ReviewNotSentCode {
  if (reason === "no_phone" || reason === "no_email") return "no_customer_contact";
  if (reason === "suppressed") return "suppressed_email";
  return smsFailureCode(reason ?? "send_failed");
}

/** Map a text send failure to the owner notice. */
export function smsFailureCode(reason: string): ReviewNotSentCode {
  if (reason === "sms_suppressed" || reason === "suppressed") return "suppressed_sms";
  if (reason === "messaging_off") return "messaging_off";
  if (reason === "message_off") return "review_requests_off";
  if (reason === "customer_override" || reason === "job_override") {
    return "review_requests_off_for_customer";
  }
  return "send_failed";
}

/** Map an email send failure to the owner notice. */
export function emailFailureCode(reason: string | undefined): ReviewNotSentCode {
  if (reason === "messaging_off" || reason === "proactive_disabled") return "messaging_off";
  if (reason === "message_off") return "review_requests_off";
  if (reason === "customer_override" || reason === "job_override") {
    return "review_requests_off_for_customer";
  }
  return "send_failed";
}

function formatAskDate(date: Date, timezone: string): string {
  try {
    return date.toLocaleDateString("en-US", {
      month: "short",
      day: "numeric",
      timeZone: timezone,
    });
  } catch {
    return date.toLocaleDateString("en-US", { month: "short", day: "numeric" });
  }
}

/** Plain owner-facing sentence. No em dashes. */
export function reviewNotSentReason(
  code: ReviewNotSentCode,
  opts: { lastAskedOn?: string | null; detail?: string | null } = {},
): string {
  switch (code) {
    case "review_requests_off":
      return "Review requests are off in Settings.";
    case "review_requests_off_for_customer":
      return "Review requests are off for this customer.";
    case "missing_review_url":
      return "Your review destination is an external link, but no link is saved in Settings.";
    case "invalid_review_url":
      return "The review link saved in Settings is not a working web address.";
    case "no_customer_contact":
      return "This customer has no phone number or email address.";
    case "no_email_for_email_preference":
      return "Review requests are set to email, but this customer has no email address.";
    case "no_phone_for_sms_preference":
      return "Review requests are set to text, but this customer has no phone number.";
    case "suppressed_sms":
      return "This customer opted out of texts.";
    case "suppressed_email":
      return "This customer opted out of emails.";
    case "messaging_off":
      return "Village customer messages are paused in Settings.";
    case "asked_recently":
      return opts.lastAskedOn
        ? `This customer was already asked for a review on ${opts.lastAskedOn}. Village asks each customer at most once every 90 days.`
        : "This customer was already asked for a review recently. Village asks each customer at most once every 90 days.";
    case "send_failed":
      return opts.detail
        ? `The message could not be sent (${opts.detail}).`
        : "The message could not be sent.";
  }
}

export async function formatLastAskedOn(tenantId: string, date: Date): Promise<string> {
  const timezone = await getProviderTimezone(tenantId).catch(() => "America/New_York");
  return formatAskDate(date, timezone);
}

/**
 * Record a review request that did not send. Tenant-scoped writes only
 * (comms.* tables).
 */
export async function recordReviewRequestNotSent(opts: {
  tenantId: string;
  bookingId: string | null;
  invoiceId: string | null;
  customerName: string | null;
  channel: "sms" | "email" | null;
  code: ReviewNotSentCode;
  reason: string;
  /**
   * Also write a ConversationEvent. Off for automatic asked-recently skips:
   * a recurring weekly invoice would otherwise add one every week.
   */
  writeEvent?: boolean;
  now?: Date;
}): Promise<void> {
  const now = opts.now ?? new Date();
  const timelineReason = `Not sent. ${opts.reason}`;

  if (opts.bookingId) {
    try {
      await prisma.bookingCommunicationDelivery.upsert({
        where: {
          tenantId_bookingId_controlId: {
            tenantId: opts.tenantId,
            bookingId: opts.bookingId,
            controlId: "reviewRequests",
          },
        },
        update: {
          status: "skipped",
          reason: timelineReason,
          ...(opts.channel ? { channel: opts.channel } : {}),
        },
        create: {
          tenantId: opts.tenantId,
          bookingId: opts.bookingId,
          controlId: "reviewRequests",
          channel: opts.channel ?? "sms",
          status: "skipped",
          reason: timelineReason,
          scheduledFor: now,
        },
      });
    } catch (err) {
      logger.warn("review_request.notice_timeline_failed", {
        tenantId: opts.tenantId,
        bookingId: opts.bookingId,
        err: String(err),
      });
    }
  }

  if (opts.writeEvent === false) return;

  try {
    // Hang the event on the owner's thread: the ask may have no customer
    // thread yet (email-only, or blocked before the first text).
    const providerConv = await prisma.conversation.findFirst({
      where: { tenantId: opts.tenantId, mode: "provider_dm", active: true },
      orderBy: { lastInboundAt: "desc" },
      select: { id: true },
    });
    if (!providerConv) {
      logger.info("review_request.notice_no_provider_thread", {
        tenantId: opts.tenantId,
        code: opts.code,
      });
      return;
    }
    const who = opts.customerName?.trim();
    await prisma.conversationEvent.create({
      data: {
        tenantId: opts.tenantId,
        conversationId: providerConv.id,
        kind: "status_change",
        summary: who
          ? `Review request to ${who} not sent. ${opts.reason}`
          : `Review request not sent. ${opts.reason}`,
        metadata: {
          kind: REVIEW_REQUEST_NOT_SENT_KIND,
          code: opts.code,
          reason: opts.reason,
          ...(opts.bookingId ? { bookingId: opts.bookingId } : {}),
          ...(opts.invoiceId ? { invoiceId: opts.invoiceId } : {}),
          ...(opts.bookingId
            ? { entityKind: "booking", entityId: opts.bookingId }
            : opts.invoiceId
              ? { entityKind: "invoice", entityId: opts.invoiceId }
              : {}),
        },
      },
    });
  } catch (err) {
    logger.warn("review_request.notice_event_failed", {
      tenantId: opts.tenantId,
      code: opts.code,
      err: String(err),
    });
  }
}

/** Show an email ask on the job's Upcoming messages (texts already show). */
export async function recordReviewEmailAccepted(opts: {
  tenantId: string;
  bookingId: string;
  queued: boolean;
  now?: Date;
}): Promise<void> {
  const now = opts.now ?? new Date();
  const status = opts.queued ? "queued" : "accepted";
  try {
    await prisma.bookingCommunicationDelivery.upsert({
      where: {
        tenantId_bookingId_controlId: {
          tenantId: opts.tenantId,
          bookingId: opts.bookingId,
          controlId: "reviewRequests",
        },
      },
      update: {
        status,
        channel: "email",
        reason: null,
        ...(opts.queued ? {} : { acceptedAt: now }),
      },
      create: {
        tenantId: opts.tenantId,
        bookingId: opts.bookingId,
        controlId: "reviewRequests",
        channel: "email",
        status,
        scheduledFor: now,
        ...(opts.queued ? {} : { acceptedAt: now }),
      },
    });
  } catch (err) {
    logger.warn("review_request.email_timeline_failed", {
      tenantId: opts.tenantId,
      bookingId: opts.bookingId,
      err: String(err),
    });
  }
}
