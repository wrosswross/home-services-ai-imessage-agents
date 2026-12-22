// Sends customer calendar invites (.ics) for DASHBOARD-originated bookings in
// response to the records side's comms/booking.* lifecycle events.
//
// Context: the agent/SMS scheduling path (send_calendar_invite / mark_job_status
// -> sendBookingInvite) already sends invites and stores the invite UID/sequence
// in the conversation's collected facts AND (via
// upsertBookingCalendarInviteFromAgent) in booking_calendar_invites. Dashboard
// bookings that never went through the agent still rely on this table alone.
// Cross-path: when the table row is missing, we recover the UID from conversation
// facts so a dashboard reschedule UPDATEs the same event instead of minting a
// duplicate UID. Each helper is deterministic, idempotent, and never throws on a
// "soft" delivery outcome (suppressed/blocked) so Inngest does not retry those.

import { Prisma } from "@prisma/client";

import { prisma } from "@/lib/prisma";
import { logger } from "@/lib/logger";
import { resolveInviteOrganizer } from "@/lib/calendar/invite-organizer";
import { getProviderSnapshot } from "@/lib/provider/provider-data";
import {
  buildCalendarInvite,
  buildCalendarUpdate,
  buildCalendarCancel,
  generateUid,
  icsToAttachment,
} from "@/lib/calendar/ics";
import { gatewayDeps } from "@/lib/gateway/deps";
import { sendToCustomer } from "@/lib/gateway/send-to-customer";
import { formatCustomerAppointment } from "@/lib/scheduling/format-customer-appointment";
import { getProviderTimezone } from "@/lib/scheduling/timezone";
import { wallClockToInstant } from "@/lib/scheduling/wall-clock";

// ─── Event payloads (mirror village/src/inngest/client.ts; comms has no shared
// schema, so we restate the shapes here) ─────────────────────────────────────

export interface BookingEventAddress {
  line1: string;
  line2: string | null;
  city: string;
  state: string;
  zip: string;
}

export interface BookingLifecycleEventData {
  bookingId: string;
  providerProfileId: string;
  customerEmail: string | null;
  scheduledAt: string; // Stored wall-clock slot as ISO (09:00Z = 9:00 AM provider time)
  durationMin: number;
  address: BookingEventAddress;
  service: string;
  /**
   * Optional edited booking-confirmation SMS. Max 1600 after trim.
   * Used only for the immediate confirmation text. Calendar email and later
   * reminder / status / review templates stay canonical.
   */
  smsBodyOverride?: string;
}

export interface BookingRescheduledEventData extends BookingLifecycleEventData {
  previousScheduledAt: string | null;
  /** The owner made the change (e.g. accepting Vinny's week): don't text them; crew still hear. */
  skipProviderNotice?: boolean;
}

export type DispatchResult =
  { status: "sent"; sequence: number } | { status: "skipped"; reason: string };

// ─── Pure helpers (unit-tested) ──────────────────────────────────────────────

// Placeholder values the records side writes into the NOT-NULL address columns when
// a manual job has no real address. We must not surface these to the customer.
const ADDRESS_PLACEHOLDERS = new Set(["—", "", "00000"]);

/** Single-line job-site address for the ICS LOCATION; drops app placeholders. */
export function formatBookingLocation(address: BookingEventAddress): string {
  return [
    address.line1,
    address.line2,
    address.city,
    address.state,
    address.zip,
  ]
    .map((part) => (part ?? "").trim())
    .filter((part) => part.length > 0 && !ADDRESS_PLACEHOLDERS.has(part))
    .join(", ");
}

/** Calendar event title, e.g. "Lawn Care with Mike's Plumbing". */
export function buildBookingTitle(
  service: string,
  businessName: string | null,
): string {
  const svc = service.trim() || "Service appointment";
  return businessName ? `${svc} with ${businessName}` : svc;
}

// ─── Send + classify ─────────────────────────────────────────────────────────

type SendOutcome = { ok: true } | { ok: false; retry: boolean; reason: string };

/**
 * Send one .ics email to the customer. Returns whether it succeeded and, on
 * failure, whether the caller should retry (throw) or treat it as a permanent
 * skip. AgentMail outcomes: "sent"/"queued" are success; "suppressed"/"blocked"
 * are permanent (customer opted out / no inbox) and must not retry; "failed" is
 * transient and should retry.
 */
async function sendIcsEmail(opts: {
  tenantId: string;
  toEmail: string;
  subject: string;
  bodyLines: string[];
  ics: string;
  filename: string;
  method: "REQUEST" | "CANCEL";
  trigger: "calendar_invite" | "schedule_change";
  bookingId?: string;
  messageType: "calendarInvites" | "scheduleChanges";
  replyCode?: string;
  /** The booking's wall-clock slot, for the gateway's dedupe and debounce. */
  slot?: string | null;
}): Promise<SendOutcome> {
  const attachment = icsToAttachment(opts.ics, opts.filename);
  attachment.contentType = `text/calendar; method=${opts.method}; charset=UTF-8`;

  // Through the Customer Message Gateway: an app re-entry of
  // a job the customer already heard about is dropped, a move waits and
  // merges, quiet hours and the daily cap apply, and the send is recorded.
  const result = await sendToCustomer(
    {
      tenantId: opts.tenantId,
      kind: opts.method === "CANCEL" ? "notice" : opts.trigger === "calendar_invite" ? "calendar_invite" : "invite_update",
      // A cancellation drops any invite or move still waiting to go.
      ...(opts.method === "CANCEL" ? { supersedesPending: true } : {}),
      channel: "email",
      to: opts.toEmail,
      subject: opts.subject,
      body: opts.bodyLines.filter(Boolean).join("\n"),
      bookingId: opts.bookingId ?? null,
      slot: opts.slot ?? null,
      messageType: opts.messageType,
      email: {
        trigger: opts.trigger,
        attachments: [
          {
            filename: attachment.filename,
            contentBase64: attachment.content,
            contentType: attachment.contentType,
          },
        ],
        ccProviderEmail: true,
        ...(opts.replyCode ? { replyCode: opts.replyCode } : {}),
      },
    },
    gatewayDeps,
  );

  if (result.status === "sent" || result.status === "deferred" || result.status === "merged") {
    return { ok: true };
  }
  if (result.failed) {
    return { ok: false, retry: true, reason: result.reason };
  }
  // A rule or setting stopped it: permanent, do not retry.
  return { ok: false, retry: false, reason: result.reason };
}

async function resolveSendContext(
  tenantId: string,
  event: { uid: string; bookingId: string; customerEmail: string | null },
): Promise<
  | {
      ok: true;
      organizerEmail: string;
      replyCode?: string;
      businessName: string | null;
      timezone: string;
    }
  | { ok: false; reason: string }
> {
  // The provider's inbox, or the shared replies address for Resend senders.
  const organizer = await resolveInviteOrganizer(tenantId, event);
  if (!organizer) return { ok: false, reason: "no_email_endpoint" };
  const { organizerEmail, replyCode } = organizer;
  const snapshot = await getProviderSnapshot(tenantId).catch(() => null);
  const timezone = await getProviderTimezone(tenantId, snapshot?.state ?? null);
  return {
    ok: true,
    organizerEmail,
    replyCode,
    businessName: snapshot?.businessName ?? null,
    timezone,
  };
}

// ─── Agent → table bridge (keeps dashboard reschedule on the same UID) ───────

export type BookingCalendarInviteStatus = "active" | "cancelled";

export type UpsertBookingCalendarInviteFromAgentInput = {
  bookingId: string;
  tenantId: string;
  uid: string;
  sequence: number;
  customerEmail?: string | null;
  /** "active" after REQUEST/UPDATE; "cancelled" after CANCEL. */
  status: BookingCalendarInviteStatus;
};

/**
 * Persist invite state for an agent-sent .ics so a later dashboard
 * reschedule/cancel can UPDATE the same UID instead of creating a duplicate.
 * Best-effort: callers should catch/log; email already went out.
 */
export async function upsertBookingCalendarInviteFromAgent(
  input: UpsertBookingCalendarInviteFromAgentInput,
): Promise<void> {
  const customerEmail = input.customerEmail?.trim() || null;
  const sentAt = new Date();

  await prisma.bookingCalendarInvite.upsert({
    where: { bookingId: input.bookingId },
    update: {
      uid: input.uid,
      sequence: input.sequence,
      status: input.status,
      ...(customerEmail ? { customerEmail } : {}),
      // Keep sentAt sticky once set; only fill if the row was created without it.
      ...(input.status === "active" ? { sentAt } : {}),
    },
    create: {
      bookingId: input.bookingId,
      tenantId: input.tenantId,
      uid: input.uid,
      sequence: input.sequence,
      status: input.status,
      customerEmail,
      // Agent already delivered the .ics; mark sent so dashboard dispatch
      // treats this as an existing invite (UPDATE/CANCEL), not a fresh create.
      sentAt,
    },
  });
}

export type AgentInviteFactsLookup = {
  uid: string;
  sequence: number;
  customerEmail: string | null;
  cancelled: boolean;
};

/**
 * Recover an agent-sent invite UID/sequence from conversation collectedFacts
 * when booking_calendar_invites has no row yet (legacy agent invites).
 */
export async function findAgentCalendarInviteByBookingId(
  bookingId: string,
): Promise<AgentInviteFactsLookup | null> {
  const rows = await prisma.$queryRaw<
    Array<{
      calendar_invite_uid: string | null;
      calendar_invite_sequence: number | null;
      calendar_invite_cancelled: boolean | null;
      attendees: unknown;
    }>
  >(Prisma.sql`
    SELECT
      collected_facts->>'calendar_invite_uid' AS calendar_invite_uid,
      NULLIF(collected_facts->>'calendar_invite_sequence', '')::int
        AS calendar_invite_sequence,
      COALESCE((collected_facts->>'calendar_invite_cancelled')::boolean, false)
        AS calendar_invite_cancelled,
      collected_facts->'calendar_invite_attendees' AS attendees
    FROM comms.conversation_contexts
    WHERE collected_facts->>'booking_id' = ${bookingId}
      AND NULLIF(collected_facts->>'calendar_invite_uid', '') IS NOT NULL
    ORDER BY updated_at DESC
    LIMIT 1
  `);

  const row = rows[0];
  if (!row?.calendar_invite_uid) return null;

  let customerEmail: string | null = null;
  if (Array.isArray(row.attendees)) {
    const first = row.attendees.find(
      (e): e is string => typeof e === "string" && e.includes("@"),
    );
    customerEmail = first ?? null;
  }

  return {
    uid: row.calendar_invite_uid,
    sequence:
      typeof row.calendar_invite_sequence === "number"
        ? row.calendar_invite_sequence
        : 0,
    customerEmail,
    cancelled: row.calendar_invite_cancelled === true,
  };
}

type InviteRowState = {
  uid: string;
  sequence: number;
  status: string;
  sentAt: Date | null;
  customerEmail?: string | null;
};

/**
 * Resolve invite state for a booking: table row first, then conversation facts.
 * Returns null when no UID exists anywhere (safe to mint a new invite).
 */
async function resolveExistingInviteState(
  bookingId: string,
): Promise<InviteRowState | null> {
  const existing = await prisma.bookingCalendarInvite.findUnique({
    where: { bookingId },
    select: {
      uid: true,
      sequence: true,
      status: true,
      sentAt: true,
      customerEmail: true,
    },
  });

  if (existing?.sentAt) return existing;

  const fromFacts = await findAgentCalendarInviteByBookingId(bookingId);
  if (!fromFacts) return existing?.uid ? existing : null;

  // Facts-only: treat as already sent so callers UPDATE rather than recreate.
  return {
    uid: fromFacts.uid,
    sequence: fromFacts.sequence,
    status: fromFacts.cancelled ? "cancelled" : "active",
    sentAt: new Date(),
    customerEmail: fromFacts.customerEmail,
  };
}

// ─── Public dispatchers ──────────────────────────────────────────────────────

/** comms/booking.created → send the customer a fresh REQUEST invite. */
export async function dispatchBookingCreated(
  data: BookingLifecycleEventData,
): Promise<DispatchResult> {
  const tenantId = data.providerProfileId;
  if (!data.customerEmail)
    return { status: "skipped", reason: "no_customer_email" };

  const existing = await prisma.bookingCalendarInvite.findUnique({
    where: { bookingId: data.bookingId },
    select: { uid: true, sentAt: true },
  });
  if (existing?.sentAt) return { status: "skipped", reason: "already_sent" };

  // Reuse a UID if a prior partial run already created the row.
  const inviteUid = existing?.uid ?? generateUid();
  const ctx = await resolveSendContext(tenantId, {
    uid: inviteUid,
    bookingId: data.bookingId,
    customerEmail: data.customerEmail,
  });
  if (!ctx.ok) return { status: "skipped", reason: ctx.reason };

  const title = buildBookingTitle(data.service, ctx.businessName);
  const location = formatBookingLocation(data.address);

  // Reuse a UID if a prior partial run already created the row.
  const { uid, ics } = buildCalendarInvite({
    title,
    // data.scheduledAt is the stored wall-clock slot; .ics needs the real instant.
    startIso: wallClockToInstant(data.scheduledAt, ctx.timezone).toISOString(),
    durationMinutes: data.durationMin,
    organizerEmail: ctx.organizerEmail,
    attendees: [data.customerEmail],
    location: location || undefined,
    description: "Scheduled with Village.",
    uid: inviteUid,
  });

  const outcome = await sendIcsEmail({
    tenantId,
    toEmail: data.customerEmail,
    subject: `Invitation: ${title}`,
    bodyLines: [
      "Your appointment is confirmed:",
      title,
      `When: ${formatCustomerAppointment(data.scheduledAt, { timezone: ctx.timezone })}`,
      `Duration: ${data.durationMin} minutes`,
      location ? `Where: ${location}` : "",
      "",
      "A calendar invite is attached so you can add it to your calendar.",
    ],
    ics,
    filename: "invite.ics",
    method: "REQUEST",
    trigger: "calendar_invite",
    messageType: "calendarInvites",
    bookingId: data.bookingId,
    replyCode: ctx.replyCode,
    slot: new Date(data.scheduledAt).toISOString(),
  });

  if (!outcome.ok) {
    if (outcome.retry)
      throw new Error(`booking invite send failed: ${outcome.reason}`);
    logger.warn("booking_invite.created_skipped", {
      tenantId,
      bookingId: data.bookingId,
      reason: outcome.reason,
    });
    return { status: "skipped", reason: outcome.reason };
  }

  await prisma.bookingCalendarInvite.upsert({
    where: { bookingId: data.bookingId },
    update: {
      uid,
      sequence: 0,
      status: "active",
      customerEmail: data.customerEmail,
      sentAt: new Date(),
    },
    create: {
      bookingId: data.bookingId,
      tenantId,
      uid,
      sequence: 0,
      status: "active",
      customerEmail: data.customerEmail,
      sentAt: new Date(),
    },
  });

  logger.info("booking_invite.created_sent", {
    tenantId,
    bookingId: data.bookingId,
  });
  return { status: "sent", sequence: 0 };
}

/** comms/booking.rescheduled → send an UPDATE (same UID, +1 sequence). */
export async function dispatchBookingRescheduled(
  data: BookingRescheduledEventData,
): Promise<DispatchResult> {
  const tenantId = data.providerProfileId;
  if (!data.customerEmail)
    return { status: "skipped", reason: "no_customer_email" };

  const existing = await resolveExistingInviteState(data.bookingId);

  // No prior invite anywhere (table or agent facts): treat the reschedule as
  // the first invite the customer receives.
  if (!existing?.sentAt) {
    return dispatchBookingCreated(data);
  }

  const ctx = await resolveSendContext(tenantId, {
    uid: existing.uid,
    bookingId: data.bookingId,
    customerEmail: data.customerEmail,
  });
  if (!ctx.ok) return { status: "skipped", reason: ctx.reason };

  const title = buildBookingTitle(data.service, ctx.businessName);
  const location = formatBookingLocation(data.address);
  const sequence = existing.sequence + 1;

  const ics = buildCalendarUpdate({
    uid: existing.uid,
    sequence,
    title,
    // data.scheduledAt is the stored wall-clock slot; .ics needs the real instant.
    startIso: wallClockToInstant(data.scheduledAt, ctx.timezone).toISOString(),
    durationMinutes: data.durationMin,
    organizerEmail: ctx.organizerEmail,
    attendees: [data.customerEmail],
    location: location || undefined,
    description: "Updated by Village.",
  });

  const outcome = await sendIcsEmail({
    tenantId,
    toEmail: data.customerEmail,
    subject: `Updated: ${title}`,
    bodyLines: [
      "Your appointment has been rescheduled:",
      title,
      `New time: ${formatCustomerAppointment(data.scheduledAt, { timezone: ctx.timezone })}`,
      `Duration: ${data.durationMin} minutes`,
      location ? `Where: ${location}` : "",
      "",
      "An updated calendar invite is attached.",
    ],
    ics,
    filename: "invite.ics",
    method: "REQUEST",
    trigger: "schedule_change",
    messageType: "scheduleChanges",
    bookingId: data.bookingId,
    replyCode: ctx.replyCode,
    slot: new Date(data.scheduledAt).toISOString(),
  });

  if (!outcome.ok) {
    if (outcome.retry)
      throw new Error(`booking reschedule send failed: ${outcome.reason}`);
    logger.warn("booking_invite.rescheduled_skipped", {
      tenantId,
      bookingId: data.bookingId,
      reason: outcome.reason,
    });
    return { status: "skipped", reason: outcome.reason };
  }

  // Upsert so facts-only recoveries also land a durable table row.
  await prisma.bookingCalendarInvite.upsert({
    where: { bookingId: data.bookingId },
    update: {
      uid: existing.uid,
      sequence,
      status: "active",
      customerEmail: data.customerEmail,
      sentAt: existing.sentAt ?? new Date(),
    },
    create: {
      bookingId: data.bookingId,
      tenantId,
      uid: existing.uid,
      sequence,
      status: "active",
      customerEmail: data.customerEmail,
      sentAt: existing.sentAt ?? new Date(),
    },
  });

  logger.info("booking_invite.rescheduled_sent", {
    tenantId,
    bookingId: data.bookingId,
    sequence,
  });
  return { status: "sent", sequence };
}

/** comms/booking.cancelled → send a CANCEL (same UID, +1 sequence). */
export async function dispatchBookingCancelled(
  data: BookingLifecycleEventData,
): Promise<DispatchResult> {
  const tenantId = data.providerProfileId;

  const existing = await resolveExistingInviteState(data.bookingId);

  // Nothing was ever sent → there is no invite on the customer's calendar to
  // cancel. Skip rather than emailing a cancellation for an unknown event.
  if (!existing?.sentAt)
    return { status: "skipped", reason: "no_invite_to_cancel" };
  if (existing.status === "cancelled")
    return { status: "skipped", reason: "already_cancelled" };

  const toEmail = data.customerEmail ?? existing.customerEmail ?? null;
  if (!toEmail) return { status: "skipped", reason: "no_customer_email" };

  const ctx = await resolveSendContext(tenantId, {
    uid: existing.uid,
    bookingId: data.bookingId,
    customerEmail: toEmail,
  });
  if (!ctx.ok) return { status: "skipped", reason: ctx.reason };

  const title = buildBookingTitle(data.service, ctx.businessName);
  const sequence = existing.sequence + 1;

  const ics = buildCalendarCancel({
    uid: existing.uid,
    sequence,
    organizerEmail: ctx.organizerEmail,
    attendees: [toEmail],
  });

  const outcome = await sendIcsEmail({
    tenantId,
    toEmail,
    subject: `Cancelled: ${title}`,
    bodyLines: [
      `The following appointment has been cancelled: ${title}`,
      "",
      "The attached calendar update will remove it from your calendar.",
    ],
    ics,
    filename: "cancel.ics",
    method: "CANCEL",
    trigger: "schedule_change",
    messageType: "scheduleChanges",
    bookingId: data.bookingId,
    replyCode: ctx.replyCode,
    slot: new Date(data.scheduledAt).toISOString(),
  });

  if (!outcome.ok) {
    if (outcome.retry)
      throw new Error(`booking cancel send failed: ${outcome.reason}`);
    logger.warn("booking_invite.cancelled_skipped", {
      tenantId,
      bookingId: data.bookingId,
      reason: outcome.reason,
    });
    return { status: "skipped", reason: outcome.reason };
  }

  await prisma.bookingCalendarInvite.upsert({
    where: { bookingId: data.bookingId },
    update: {
      uid: existing.uid,
      sequence,
      status: "cancelled",
      customerEmail: toEmail,
    },
    create: {
      bookingId: data.bookingId,
      tenantId,
      uid: existing.uid,
      sequence,
      status: "cancelled",
      customerEmail: toEmail,
      sentAt: existing.sentAt ?? new Date(),
    },
  });

  logger.info("booking_invite.cancelled_sent", {
    tenantId,
    bookingId: data.bookingId,
    sequence,
  });
  return { status: "sent", sequence };
}
