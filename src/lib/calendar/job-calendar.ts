// Best-effort calendar invite helpers called from mark-job-status transitions.
// Separated from the tool to keep merge conflicts minimal: mark-job-status only
// needs to call sendBookingInvite() on on_my_way and sendBookingCancel() on
// job_cancel, both wrapped in try/catch.

import { Prisma } from "@prisma/client";

import { formatJobAddress } from "@/lib/address/format-job-address";
import { logger } from "@/lib/logger";
import { prisma } from "@/lib/prisma";
import { upsertBookingCalendarInviteFromAgent } from "@/lib/calendar/booking-invite-dispatch";
import {
  buildCalendarInvite,
  buildCalendarCancel,
  icsToAttachment,
} from "@/lib/calendar/ics";
import { sendOutboundEmail } from "@/lib/channels/agentmail/outbound";
import { formatCustomerAppointment } from "@/lib/scheduling/format-customer-appointment";
import { getProviderTimezone } from "@/lib/scheduling/timezone";
import { wallClockToInstant } from "@/lib/scheduling/wall-clock";

// ─── Types ──────────────────────────────────────────────────────────────────

type BookingCalendarOpts = {
  tenantId: string;
  conversationId: string;
  bookingId: string;
};

export type BookingCalendarRow = {
  service_name: string | null;
  scheduled_at: Date | null;
  address_line_1: string | null;
  address_line_2: string | null;
  city: string | null;
  state: string | null;
  zip: string | null;
  customer_email: string | null;
  customer_first_name: string | null;
  business_name: string | null;
  estimated_duration_min: number | null;
};

/**
 * Load the booking fields an .ics invite needs from Village public.*.
 * Menu name first, then category. Never join a fictional `public.services`.
 */
export function bookingCalendarDetailsSql(bookingId: string, tenantId: string) {
  return Prisma.sql`
    SELECT
      COALESCE(
        NULLIF(BTRIM(b.custom_service_name), ''),
        NULLIF(BTRIM(ps.name), ''),
        sc.name
      ) AS service_name,
      b.scheduled_at,
      b.address_line_1,
      b.address_line_2,
      b.city,
      b.state,
      b.zip,
      COALESCE(b.customer_email, c.email, cu.email) AS customer_email,
      COALESCE(b.customer_name, c.name, cu.first_name) AS customer_first_name,
      pp.business_name,
      b.estimated_duration_min
    FROM public.bookings b
    LEFT JOIN public.customer_profiles cp ON cp.id = b.customer_profile_id
    LEFT JOIN public.users cu ON cu.id = cp.user_id
    LEFT JOIN public.customers c ON c.id = b.customer_id
    LEFT JOIN public.provider_profiles pp ON pp.id = b.provider_profile_id
    LEFT JOIN public.provider_services ps ON ps.id = b.provider_service_id
    LEFT JOIN public.service_offerings so ON so.id = b.service_offering_id
    LEFT JOIN public.service_categories sc ON sc.id = so.service_category_id
    WHERE b.id = ${bookingId}::uuid
      AND b.provider_profile_id = ${tenantId}::uuid
    LIMIT 1
  `;
}

export function formatCalendarInviteLocation(row: BookingCalendarRow): string {
  return formatJobAddress({
    line1: row.address_line_1,
    line2: row.address_line_2,
    city: row.city,
    state: row.state,
    zip: row.zip,
  });
}

async function loadBookingCalendarRow(
  bookingId: string,
  tenantId: string,
): Promise<BookingCalendarRow | undefined> {
  const rows = await prisma.$queryRaw<BookingCalendarRow[]>(
    bookingCalendarDetailsSql(bookingId, tenantId),
  );
  return rows[0];
}

// ─── on_my_way: send calendar invite to customer ────────────────────────────

export async function sendBookingInvite(
  opts: BookingCalendarOpts,
): Promise<void> {
  const { tenantId, conversationId, bookingId } = opts;
  const booking = await loadBookingCalendarRow(bookingId, tenantId);
  if (!booking?.customer_email || !booking.scheduled_at) {
    logger.info("job_calendar.invite_skipped", {
      bookingId,
      reason: !booking?.customer_email
        ? "no_customer_email"
        : "no_scheduled_at",
    });
    return;
  }

  const endpoint = await prisma.channelEndpoint.findFirst({
    where: { tenantId, channel: "email", active: true },
    select: { address: true },
  });
  if (!endpoint) {
    logger.info("job_calendar.invite_skipped", {
      bookingId,
      reason: "no_email_endpoint",
    });
    return;
  }

  const title = booking.service_name
    ? `${booking.service_name} with ${booking.business_name ?? "Village Provider"}`
    : `Service appointment with ${booking.business_name ?? "Village Provider"}`;

  const durationMinutes = booking.estimated_duration_min ?? 60;
  const timezone = await getProviderTimezone(tenantId, booking.state);
  const location = formatCalendarInviteLocation(booking);
  // scheduled_at is the wall-clock slot; the .ics needs the real instant.
  const startIso = wallClockToInstant(booking.scheduled_at, timezone).toISOString();

  const { uid, ics } = buildCalendarInvite({
    title,
    startIso,
    durationMinutes,
    organizerEmail: endpoint.address,
    attendees: [booking.customer_email],
    description: `Service appointment${booking.customer_first_name ? ` for ${booking.customer_first_name}` : ""}`,
    location: location || undefined,
  });

  const attachment = icsToAttachment(ics);

  const inviteSend = await sendOutboundEmail({
    tenantId,
    conversationId,
    toEmail: booking.customer_email,
    toName: booking.customer_first_name ?? undefined,
    subject: `Invitation: ${title}`,
    bodyText: [
      "You have an upcoming appointment:",
      title,
      `When: ${formatCustomerAppointment(booking.scheduled_at, { timezone })}`,
      `Duration: ${durationMinutes} minutes`,
      location ? `Where: ${location}` : "",
      "",
      "A calendar invite is attached. Open it to add this event to your calendar.",
    ]
      .filter(Boolean)
      .join("\n"),
    attachments: [
      {
        filename: attachment.filename,
        content: Buffer.from(attachment.content, "base64"),
        contentType: attachment.contentType,
      },
    ],
    trigger: "calendar_invite",
    messageType: "calendarInvites",
    bookingId,
    ccProviderEmail: true,
  });

  if (inviteSend.status !== "sent" && inviteSend.status !== "queued") {
    logger.warn("job_calendar.invite_email_not_sent", {
      bookingId,
      status: inviteSend.status,
      reason: inviteSend.reason,
    });
    return;
  }

  // Persist UID so cancellation can reference the same event
  try {
    const existing = await prisma.conversationContext.findUnique({
      where: { conversationId },
      select: { collectedFacts: true },
    });

    const mergedFacts = {
      ...((existing?.collectedFacts as object) ?? {}),
      calendar_invite_uid: uid,
      calendar_invite_sequence: 0,
      calendar_invite_title: title,
      calendar_invite_start_iso: startIso,
      calendar_invite_duration_minutes: durationMinutes,
      calendar_invite_attendees: [booking.customer_email],
      ...(location ? { calendar_invite_location: location } : {}),
      booking_id: bookingId,
    };

    await prisma.conversationContext.upsert({
      where: { conversationId },
      create: { conversationId, collectedFacts: mergedFacts },
      update: { collectedFacts: mergedFacts },
    });
  } catch (err) {
    logger.warn("job_calendar.invite_uid_save_failed", { err: String(err) });
  }

  try {
    await upsertBookingCalendarInviteFromAgent({
      bookingId,
      tenantId,
      uid,
      sequence: 0,
      customerEmail: booking.customer_email,
      status: "active",
    });
  } catch (err) {
    logger.warn("job_calendar.invite_row_upsert_failed", {
      err: String(err),
      bookingId,
    });
  }

  logger.info("job_calendar.invite_sent", {
    bookingId,
    uid,
    customerEmail: booking.customer_email,
  });
}

// ─── job_cancel: send calendar cancellation to customer ─────────────────────

export async function sendBookingCancel(
  opts: BookingCalendarOpts,
): Promise<void> {
  const { tenantId, conversationId, bookingId } = opts;

  // Look up the calendar UID from ConversationContext
  const ctxRow = await prisma.conversationContext.findUnique({
    where: { conversationId },
    select: { collectedFacts: true },
  });

  const facts = (ctxRow?.collectedFacts ?? {}) as Record<string, unknown>;
  const calendarUid = facts.calendar_invite_uid as string | undefined;
  if (!calendarUid) {
    logger.info("job_calendar.cancel_skipped", {
      bookingId,
      reason: "no_calendar_uid",
    });
    return;
  }

  const sequence = ((facts.calendar_invite_sequence as number) ?? 0) + 1;

  const endpoint = await prisma.channelEndpoint.findFirst({
    where: { tenantId, channel: "email", active: true },
    select: { address: true },
  });
  if (!endpoint) {
    logger.info("job_calendar.cancel_skipped", {
      bookingId,
      reason: "no_email_endpoint",
    });
    return;
  }

  const booking = await loadBookingCalendarRow(bookingId, tenantId);
  if (!booking?.customer_email) {
    logger.info("job_calendar.cancel_skipped", {
      bookingId,
      reason: "no_customer_email",
    });
    return;
  }

  const ics = buildCalendarCancel({
    uid: calendarUid,
    sequence,
    organizerEmail: endpoint.address,
    attendees: [booking.customer_email],
  });

  const attachment = icsToAttachment(ics, "cancel.ics");
  // Override contentType for cancellation
  attachment.contentType = "text/calendar; method=CANCEL; charset=UTF-8";

  const eventLabel = booking.service_name ?? "your upcoming appointment";

  const cancelSend = await sendOutboundEmail({
    tenantId,
    conversationId,
    toEmail: booking.customer_email,
    subject: `Cancelled: ${eventLabel}`,
    bodyText: [
      `The following appointment has been cancelled: ${eventLabel}`,
      "",
      "The attached calendar update will remove it from your calendar.",
      "We apologize for any inconvenience.",
    ].join("\n"),
    attachments: [
      {
        filename: attachment.filename,
        content: Buffer.from(attachment.content, "base64"),
        contentType: attachment.contentType,
      },
    ],
    trigger: "schedule_change",
    messageType: "scheduleChanges",
    bookingId,
    ccProviderEmail: true,
  });

  if (cancelSend.status !== "sent" && cancelSend.status !== "queued") {
    logger.warn("job_calendar.cancel_email_not_sent", {
      bookingId,
      status: cancelSend.status,
      reason: cancelSend.reason,
    });
    return;
  }

  // Update sequence in context
  try {
    const updatedFacts = {
      ...facts,
      calendar_invite_sequence: sequence,
      calendar_invite_cancelled: true,
    };
    await prisma.conversationContext.update({
      where: { conversationId },
      data: { collectedFacts: updatedFacts },
    });
  } catch (err) {
    logger.warn("job_calendar.cancel_sequence_save_failed", {
      err: String(err),
    });
  }

  try {
    await upsertBookingCalendarInviteFromAgent({
      bookingId,
      tenantId,
      uid: calendarUid,
      sequence,
      customerEmail: booking.customer_email,
      status: "cancelled",
    });
  } catch (err) {
    logger.warn("job_calendar.cancel_invite_row_upsert_failed", {
      err: String(err),
      bookingId,
    });
  }

  logger.info("job_calendar.cancel_sent", {
    bookingId,
    uid: calendarUid,
    customerEmail: booking.customer_email,
  });
}
