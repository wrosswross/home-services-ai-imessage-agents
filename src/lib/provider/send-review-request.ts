// The one review request sender. Invoice paid, Finish with no invoice, and
// Vinny's send_review_request tool all land here, so the setting check,
// per-job dedupe, 90-day cadence, and "didn't send" notices live in one place.

import { Prisma } from "@prisma/client";
import { randomUUID } from "crypto";

import { logger } from "@/lib/logger";
import { prisma } from "@/lib/prisma";
import { sendOutboundEmail } from "@/lib/channels/agentmail/outbound";
import { deliverCustomerSms } from "@/lib/delivery/deliver-customer-sms";
import { customerStatusIdempotencyKey } from "@/lib/delivery/customer-status-sms";
import { buildReviewPublicUrl } from "@/lib/documents/document-delivery";
import { resolveBookingServiceLabel } from "@/lib/scheduling/booking-service-label";
import {
  generateReviewToken,
  isUsableReviewUrl,
  readReviewPolicy,
  resolveReviewDestination,
  reviewRequestMessage,
} from "@/lib/provider/review-policy";
import {
  isCustomerCommunicationEnabledForCustomer,
  resolveCustomerCommunicationForBooking,
} from "@/lib/provider/customer-communication-overrides";
import { isReviewRequestsEnabled } from "@/lib/provider/customer-communication-policy";
import {
  loadReviewAskIdentity,
  normalizeAskPhone,
  releaseReviewAsk,
  reserveReviewAsk,
  reviewSubjectKey,
} from "@/lib/provider/review-request-cadence";
import { providerCanRequestReviews } from "@/lib/provider/review-plan";
import {
  emailFailureCode,
  formatLastAskedOn,
  recordReviewEmailAccepted,
  recordReviewRequestNotSent,
  reviewNotSentReason,
  smsFailureCode,
  type ReviewNotSentCode,
} from "@/lib/provider/review-request-notice";

export type ReviewRequestResult = {
  status:
    | "sent"
    | "blocked"
    | "no_review_url"
    | "no_customer_contact"
    | "suppressed"
    | "skipped"
    | "failed";
  channel?: "email" | "sms";
  /** Machine code. For skipped: already_requested_for_job | asked_recently | imported_record. */
  reason?: string;
  destination?: "village" | "external";
  /** Plain sentence for the owner when the request did not send. */
  notice?: string;
  /** Earlier ask that caused a skip (ISO). */
  lastAskedAt?: string;
};

const REVIEW_LINK_TTL_MS = 30 * 24 * 60 * 60 * 1000;

type InvoiceCustomer = {
  customer_id: string | null;
  customer_name: string | null;
  customer_email: string | null;
  customer_phone: string | null;
  booking_id: string | null;
};

type BookingCustomer = {
  customer_first_name: string | null;
  customer_email: string | null;
  customer_phone: string | null;
  custom_service_name?: string | null;
  provider_service_name: string | null;
};

export async function sendReviewRequest(opts: {
  tenantId: string;
  bookingId?: string;
  invoiceId?: string;
  /** Set when the provider asked (Vinny). Absent for automatic paths. */
  ctx?: {
    conversationId: string;
    mode: string;
    channel: string;
    actorId: string;
  };
  now?: Date;
}): Promise<ReviewRequestResult> {
  const { tenantId, invoiceId } = opts;
  const now = opts.now ?? new Date();
  const manual = Boolean(opts.ctx);
  if (!opts.bookingId && !invoiceId) {
    return { status: "failed", reason: "missing_subject" };
  }

  // Lite and Pro only, like Village. Refuse here too so no automatic path
  // can send for a Free account.
  if (!(await providerCanRequestReviews(tenantId))) {
    return {
      status: "blocked",
      reason: "plan_not_included",
      notice: "Review requests are part of Lite and Pro.",
    };
  }

  const prefs = await prisma.providerPreferences.findUnique({
    where: { tenantId },
    select: { channelPolicy: true, proactiveEnabled: true },
  });
  const reviewPolicy = readReviewPolicy(prefs?.channelPolicy);
  const destination = resolveReviewDestination(reviewPolicy);

  let invoiceCustomer: InvoiceCustomer | null = null;
  if (invoiceId) {
    const invoiceRows = await prisma.$queryRaw<InvoiceCustomer[]>(Prisma.sql`
      SELECT customer_id, customer_name, customer_email, customer_phone, booking_id
      FROM public.invoices
      WHERE id = ${invoiceId}::uuid
        AND provider_profile_id = ${tenantId}::uuid
      LIMIT 1
    `);
    if (invoiceRows.length === 0) {
      return { status: "failed", reason: "invoice_not_found", destination };
    }
    invoiceCustomer = invoiceRows[0]!;
  }

  const requestedBookingId = opts.bookingId ?? invoiceCustomer?.booking_id ?? undefined;
  const rows = requestedBookingId
    ? await prisma.$queryRaw<BookingCustomer[]>(Prisma.sql`
        SELECT
          COALESCE(b.customer_name, c.name, u.first_name) AS customer_first_name,
          COALESCE(b.customer_email, c.email, u.email) AS customer_email,
          COALESCE(b.customer_phone, c.phone, u.phone) AS customer_phone,
          b.custom_service_name,
          ps.name AS provider_service_name
        FROM public.bookings b
        LEFT JOIN public.customer_profiles cp ON cp.id = b.customer_profile_id
        LEFT JOIN public.users u ON u.id = cp.user_id
        LEFT JOIN public.customers c ON c.id = b.customer_id
        LEFT JOIN public.provider_services ps ON ps.id = b.provider_service_id
        WHERE b.id = ${requestedBookingId}::uuid
          AND b.provider_profile_id = ${tenantId}::uuid
        LIMIT 1
      `)
    : [];
  const booking = rows[0];

  if (requestedBookingId && !booking) {
    // A job we cannot load for this tenant. Asked for by job id: stop. Came
    // from an invoice: treat it as an invoice-only ask and never touch a
    // job this tenant does not own.
    if (opts.bookingId || !invoiceCustomer) {
      return { status: "failed", reason: "booking_not_found", destination };
    }
    logger.warn("review_request.invoice_booking_missing", { tenantId, invoiceId });
  }
  const bookingId = booking ? requestedBookingId : undefined;

  const customerName =
    booking?.customer_first_name ?? invoiceCustomer?.customer_name?.split(" ")[0] ?? null;
  const customerEmail = booking?.customer_email ?? invoiceCustomer?.customer_email ?? null;
  const customerPhone = booking?.customer_phone ?? invoiceCustomer?.customer_phone ?? null;
  // The owner's name for the job (custom name, then menu item); omit the
  // category fallback for copy.
  const serviceName = resolveBookingServiceLabel({
    customServiceName: booking?.custom_service_name,
    providerServiceName: booking?.provider_service_name,
  });

  const notSent = async (
    result: ReviewRequestResult,
    code: ReviewNotSentCode,
    extra: {
      channel?: "sms" | "email";
      lastAskedOn?: string;
      detail?: string;
      writeEvent?: boolean;
    } = {},
  ): Promise<ReviewRequestResult> => {
    const notice = reviewNotSentReason(code, extra);
    await recordReviewRequestNotSent({
      tenantId,
      bookingId: bookingId ?? null,
      invoiceId: invoiceId ?? null,
      customerName,
      channel: extra.channel ?? null,
      code,
      reason: notice,
      writeEvent: extra.writeEvent,
      now,
    });
    logger.info("review_request.not_sent", {
      tenantId,
      bookingId,
      invoiceId,
      status: result.status,
      code,
    });
    return { ...result, notice };
  };

  // 1. The one review-requests setting (with any per-customer override).
  const communication = bookingId
    ? await resolveCustomerCommunicationForBooking({
        tenantId,
        bookingId,
        channelPolicy: prefs?.channelPolicy,
        controlId: "reviewRequests",
      })
    : {
        enabled: await isCustomerCommunicationEnabledForCustomer({
          tenantId,
          customerId: invoiceCustomer?.customer_id ?? null,
          channelPolicy: prefs?.channelPolicy,
          controlId: "reviewRequests",
        }),
        bodyOverride: null,
      };
  if (!communication.enabled) {
    const settingOff = !isReviewRequestsEnabled(prefs?.channelPolicy);
    return notSent(
      { status: "blocked", reason: "review_requests_off", destination },
      settingOff ? "review_requests_off" : "review_requests_off_for_customer",
    );
  }

  // 2. External destination needs a link that works.
  const externalUrl = reviewPolicy.reviewUrl?.trim() || null;
  if (destination === "external" && !isUsableReviewUrl(externalUrl)) {
    const code = externalUrl ? "invalid_review_url" : "missing_review_url";
    return notSent({ status: "no_review_url", reason: code, destination }, code);
  }

  // 3. Channel.
  if (!customerEmail && !customerPhone) {
    return notSent({ status: "no_customer_contact", destination }, "no_customer_contact");
  }
  const channelPref = reviewPolicy.channelPreference ?? "auto";
  let channel: "email" | "sms";
  if (channelPref === "email") {
    if (!customerEmail) {
      const code = "no_email_for_email_preference";
      return notSent({ status: "no_customer_contact", reason: code, destination }, code);
    }
    channel = "email";
  } else if (channelPref === "sms") {
    if (!customerPhone) {
      const code = "no_phone_for_sms_preference";
      return notSent({ status: "no_customer_contact", reason: code, destination }, code);
    }
    channel = "sms";
  } else {
    const conversation = customerEmail
      ? await prisma.conversation.findFirst({
          where: {
            tenantId,
            mode: { in: ["homeowner_dm", "customer_group"] },
            participants: { some: { email: customerEmail, removedAt: null } },
          },
          select: { primaryChannel: true },
          orderBy: { lastInboundAt: "desc" },
        })
      : null;
    if (conversation?.primaryChannel === "email" && customerEmail) channel = "email";
    else channel = customerPhone ? "sms" : "email";
  }

  // 4. Compose before reserving, so nothing between the insert and the
  //    send can throw and leave an ask that blocks the retry.
  const reviewToken = generateReviewToken();
  const reviewUrl = destination === "village" ? buildReviewPublicUrl(reviewToken) : externalUrl!;
  const providerInfo = await prisma.$queryRaw<Array<{ business_name: string | null }>>(Prisma.sql`
    SELECT business_name FROM public.provider_profiles
    WHERE id = ${tenantId}::uuid LIMIT 1
  `);
  const businessName = providerInfo[0]?.business_name ?? "Your provider";
  const composed = reviewRequestMessage({ destination, serviceName, reviewUrl });
  const override = communication.bodyOverride?.trim();
  const body = override
    ? override.includes(reviewUrl)
      ? override
      : `${override}\n\n${reviewUrl}`
    : composed;
  const subjectKey = reviewSubjectKey({ bookingId, invoiceId });

  // 5. Dedupe per job (both channels), at most one ask per customer per 90
  //    days, and record the ask: one transaction under advisory locks.
  //    Every channel and destination gets a row, so email-only customers
  //    have a working Village link. Email-only rows store an empty phone:
  //    the column is NOT NULL and the text reply detector never matches it.
  const identity = await loadReviewAskIdentity(prisma, {
    tenantId,
    bookingId: bookingId ?? null,
    invoiceId: invoiceId ?? null,
  });
  const reviewRequestId = randomUUID();
  const askBlock = await reserveReviewAsk({
    identity,
    reservation: {
      id: reviewRequestId,
      tenantId,
      subjectKey,
      bookingId: bookingId ?? null,
      phone: normalizeAskPhone(customerPhone),
      token: reviewToken,
      status: destination === "village" ? "waiting" : "external",
      now,
      expiresAt: new Date(now.getTime() + REVIEW_LINK_TTL_MS),
    },
  });
  if (askBlock?.kind === "imported_record") {
    return {
      status: "skipped",
      reason: "imported_record",
      destination,
      notice: "This job came in with an import, so Village won't ask for a review.",
    };
  }
  if (askBlock?.kind === "already_requested_for_job") {
    return {
      status: "skipped",
      reason: "already_requested_for_job",
      destination,
      lastAskedAt: askBlock.lastAskedAt.toISOString(),
      notice: "A review was already requested for this job.",
    };
  }
  if (askBlock?.kind === "asked_recently") {
    const lastAskedOn = await formatLastAskedOn(tenantId, askBlock.lastAskedAt);
    return notSent(
      {
        status: "skipped",
        reason: "asked_recently",
        destination,
        lastAskedAt: askBlock.lastAskedAt.toISOString(),
      },
      "asked_recently",
      // The job timeline still says why; only a provider's own ask goes on
      // the event spine (recurring invoices would flood it).
      { channel, lastAskedOn, writeEvent: manual },
    );
  }

  // A request that never went out must not count as an ask, or a retry
  // would read it as "already asked for this job".
  const unrecord = () => releaseReviewAsk({ tenantId, reviewRequestId });
  const unrecordOnThrow = async <T>(send: () => Promise<T>): Promise<T> => {
    try {
      return await send();
    } catch (err) {
      await unrecord().catch(() => undefined);
      throw err;
    }
  };

  // 6. Send.
  if (channel === "sms") {
    const sendResult = await unrecordOnThrow(() =>
      deliverCustomerSms({
        tenantId,
        phoneE164: customerPhone!,
        body,
        idempotencyKey: customerStatusIdempotencyKey(
          bookingId ?? `invoice:${invoiceId}`,
          "review_request",
        ),
        eventKind: "review_request",
        messageType: "reviewRequests",
        bookingId: bookingId ?? null,
        customerId: invoiceCustomer?.customer_id ?? null,
        reviewRequestId,
      }),
    );

    if (!sendResult.ok) {
      await unrecord();
      const code = smsFailureCode(sendResult.reason);
      const status =
        code === "suppressed_sms" ? "suppressed" : code === "send_failed" ? "failed" : "blocked";
      const reason = sendResult.reason === "no_sms_route" ? "no_sms_endpoint" : sendResult.reason;
      return notSent({ status, channel: "sms", reason, destination }, code, {
        channel: "sms",
        detail: reason.replace(/_/g, " "),
      });
    }

    logger.info(sendResult.queued ? "review_request.sms_deferred" : "review_request.sent_sms", {
      tenantId,
      bookingId,
      invoiceId,
      destination,
    });
    return { status: "sent", channel: "sms", destination };
  }

  const emailResult = await unrecordOnThrow(() =>
    sendOutboundEmail({
      tenantId,
      toEmail: customerEmail!,
      toName: customerName ?? undefined,
      subject: serviceName
        ? `How was your ${serviceName}?`
        : `How was your experience with ${businessName}?`,
      bodyText: body,
      trigger: "review_request",
      messageType: "reviewRequests",
      bookingId: bookingId ?? null,
      customerId: invoiceCustomer?.customer_id ?? null,
      customerPhone,
      idempotencyKey: `review-request:${tenantId}:${subjectKey}`,
      reviewRequestId,
    }),
  );

  if (emailResult.status === "sent" || emailResult.status === "queued") {
    if (bookingId) {
      await recordReviewEmailAccepted({
        tenantId,
        bookingId,
        queued: emailResult.status === "queued",
        now,
      });
    }
    logger.info(
      emailResult.status === "queued" ? "review_request.email_deferred" : "review_request.sent_email",
      { tenantId, bookingId, invoiceId, destination },
    );
    return { status: "sent", channel: "email", destination };
  }

  await unrecord();
  if (emailResult.status === "suppressed") {
    return notSent({ status: "suppressed", channel: "email", destination }, "suppressed_email", {
      channel: "email",
    });
  }
  const code = emailFailureCode(emailResult.reason);
  return notSent(
    {
      status: emailResult.status === "blocked" ? "blocked" : "failed",
      channel: "email",
      reason: emailResult.reason,
      destination,
    },
    code,
    { channel: "email", detail: emailResult.reason?.replace(/_/g, " ") },
  );
}
