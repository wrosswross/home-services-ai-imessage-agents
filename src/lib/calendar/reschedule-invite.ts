// Shared reschedule logic for provider_dm and customer email reply-all threads.

import type { Ctx } from "@/lib/resolver";
import {
  calendarCustomerKey,
  calendarFactsToRecord,
  inviteCustomerLabel,
  inviteMatchesCustomer,
  mergeCollectedFacts,
} from "@/lib/calendar/calendar-facts";
import { recordSchedulingApproval } from "@/lib/calendar/scheduling-approval";
import {
  formatRescheduleConfirmation,
  sendCalendarUpdateEmail,
} from "@/lib/calendar/calendar-outbound";
import { notifyScheduleChange } from "@/lib/calendar/notify-schedule-change";
import {
  loadCalendarFactsForConversation,
  primaryCalendarFactsConversationId,
} from "@/lib/calendar/scheduling-email-thread";
import { upsertBookingCalendarInviteFromAgent } from "@/lib/calendar/booking-invite-dispatch";
import { syncBookingFromCalendarInvite } from "@/lib/calendar/sync-booking-from-invite";
import { logger } from "@/lib/logger";
import { resolveInviteOrganizer } from "@/lib/calendar/invite-organizer";
import {
  checkRescheduleSlot,
  rescheduleUpcomingBooking,
} from "@/lib/calendar/reschedule-booking";
import { getProviderSnapshot } from "@/lib/provider/provider-data";
import { formatCustomerAppointmentInstant } from "@/lib/scheduling/format-customer-appointment";
import { getProviderTimezone } from "@/lib/scheduling/timezone";
import type { NormalizedRescheduleInput } from "@/lib/tools/provider/normalize-calendar-invite-input";

function formatTimeInTz(iso: string, timezone: string): string {
  return formatCustomerAppointmentInstant(iso, { timezone });
}

function customerLabelFrom(title: string, attendeeEmails: string[]): string {
  return (
    title.replace(/^Quote visit\s*-?\s*/i, "").split(" with ")[0]?.trim() ||
    attendeeEmails[0]?.split("@")[0] ||
    "the customer"
  );
}

function isCustomerInitiated(ctx: Ctx): boolean {
  return (
    ctx.role === "homeowner" &&
    (ctx.mode === "homeowner_dm" || ctx.mode === "customer_group")
  );
}

export async function executeRescheduleCalendarInvite(
  ctx: Ctx,
  normalized: NormalizedRescheduleInput,
  opts?: {
    forceApprove?: boolean;
    bookingId?: string;
    customerName?: string;
    confirmUnusual?: boolean;
    acceptedConsent?: boolean;
  },
): Promise<string> {
  const anchor = new Date();
  const customerInitiated = isCustomerInitiated(ctx);

  const snapshot = await getProviderSnapshot(ctx.tenantId);
  const timezone = await getProviderTimezone(ctx.tenantId, snapshot?.state ?? null);

  const { facts, calendar: existing } = await loadCalendarFactsForConversation(
    ctx.conversationId,
  );

  // No invite on this thread (a dashboard job, say): move the real booking
  // rather than steering the agent into booking a second one.
  if (!existing) {
    return rescheduleUpcomingBooking(ctx, normalized, {
      forceApprove: opts?.forceApprove,
      bookingId: opts?.bookingId,
      customerName: opts?.customerName,
      customerInitiated,
      timezone,
      businessName: snapshot?.businessName ?? null,
      facts,
      confirmUnusual: opts?.confirmUnusual,
      acceptedConsent: opts?.acceptedConsent,
    });
  }

  if (normalized.title) {
    const requestedFirst = normalized.title.trim().split(/\s+/)[0] ?? "";
    const requestedLabel =
      normalized.title.split("<>")[0]?.trim() || requestedFirst;
    if (
      requestedFirst &&
      !inviteMatchesCustomer(existing, {
        customerName: requestedFirst,
        emails: normalized.attendeeEmails ?? [],
      })
    ) {
      const existingLabel = inviteCustomerLabel(existing);
      return (
        `FAILED: The active invite on this thread is for ${existingLabel}, not ${requestedLabel}. ` +
        `Say "new invite for ${requestedLabel} at <time>" to create one, or name ${existingLabel} to move theirs.`
      );
    }
  }

  const title = normalized.title ?? existing.title ?? "Service appointment";
  const durationMinutes = normalized.durationMinutes ?? existing.durationMinutes ?? 60;
  const attendeeEmails = normalized.attendeeEmails ?? existing.attendeeEmails ?? [];
  const location = normalized.location ?? existing.location;
  const description = normalized.description ?? existing.description;
  const startIso = normalized.startIso;

  if (attendeeEmails.length === 0) {
    return "I need at least one attendee email to send the updated invite.";
  }

  const organizer = await resolveInviteOrganizer(ctx.tenantId, {
    uid: existing.uid,
    bookingId: existing.bookingId ?? null,
    conversationId: ctx.conversationId,
    customerEmail: attendeeEmails[0] ?? null,
  });
  if (!organizer) return "No email sender configured. Cannot send calendar update.";

  const customerLabel = customerLabelFrom(title, attendeeEmails);
  const factsConversationId = await primaryCalendarFactsConversationId(
    ctx.conversationId,
  );

  if (!opts?.forceApprove) {
    const slotCheck = await checkRescheduleSlot({
      tenantId: ctx.tenantId,
      startIso,
      durationMinutes,
      timezone,
      excludeBookingId: existing.bookingId,
    });

    if (slotCheck.status !== "ok") {
      const pendingRequest = {
        startIso,
        durationMinutes,
        title,
        attendeeEmails,
        location,
        description,
        reason: slotCheck.reason,
        status: slotCheck.status,
        requestedAt: anchor.toISOString(),
        customerLabel,
      };

      if (customerInitiated) {
        const providerMsg =
          `${customerLabel} asked to move their visit to ${formatTimeInTz(startIso, timezone)}. ` +
          `${slotCheck.reason} Reply with what you'd like to do.`;

        await notifyScheduleChange({
          tenantId: ctx.tenantId,
          bookingId: existing.bookingId ?? null,
          kind: "reschedule",
          summary: providerMsg,
          sourceConversationId: ctx.conversationId,
          customerActorId: ctx.actorId,
          pendingRequest,
          idempotencyKey: `reschedule-conflict:${ctx.conversationId}:${startIso}`,
        });

        return (
          `That time (${formatTimeInTz(startIso, timezone)}) isn't available on the schedule. ` +
          `I've asked ${snapshot?.businessName ?? "your provider"} and will follow up once they confirm.`
        );
      }

      await mergeCollectedFacts(factsConversationId, {
        pending_reschedule_request: pendingRequest,
      });

      return (
        `Can't auto-move to ${formatTimeInTz(startIso, timezone)}: ${slotCheck.reason} ` +
        `Tell me if you want to override or pick another time.`
      );
    }
  }

  const nextSequence = existing.sequence + 1;

  // Move the Village job first (an edit, never a new booking), so the
  // customer's update email can only describe a move that was saved.
  let bookingId = existing.bookingId ?? null;
  const moved = await syncBookingFromCalendarInvite({
    tenantId: ctx.tenantId,
    conversationId: ctx.conversationId,
    existingBookingId: bookingId,
    title,
    startIso,
    durationMinutes,
    attendeeEmails,
    location,
    description,
    timezone,
    // The provider overriding a conflict has already decided about the time.
    confirmUnusual: opts?.forceApprove === true || opts?.confirmUnusual === true,
    acceptedConsent:
      opts?.forceApprove === true || opts?.acceptedConsent === true || ctx.role !== "provider",
  });
  if (moved.status === "ask") return moved.message;
  if (moved.status === "failed") {
    return (
      `FAILED: the visit was not moved (${moved.message}). The customer was not sent an update. ` +
      "Tell the provider it is still at the old time."
    );
  }
  bookingId = moved.bookingId;

  const sendResult = await sendCalendarUpdateEmail({
    tenantId: ctx.tenantId,
    conversationId: factsConversationId,
    organizerEmail: organizer.organizerEmail,
    attendeeEmails,
    title,
    startIso,
    durationMinutes,
    location,
    description,
    uid: existing.uid,
    sequence: nextSequence,
    timezone,
    bookingId,
    providerConversationId:
      ctx.mode === "provider_dm" ? ctx.conversationId : undefined,
  });

  if (!sendResult.ok) {
    return (
      `OK: the visit is moved on the Village calendar, but the customer's update did not go out. ` +
      sendResult.message
    );
  }

  // Keep booking_calendar_invites in sync (no booking.rescheduled emit; agent
  // already sent the UPDATE .ics; emitting would double-email the customer).
  if (bookingId) {
    try {
      await upsertBookingCalendarInviteFromAgent({
        bookingId,
        tenantId: ctx.tenantId,
        uid: existing.uid,
        sequence: nextSequence,
        customerEmail: attendeeEmails[0] ?? null,
        status: "active",
      });
    } catch (err) {
      logger.warn("reschedule_calendar_invite.invite_row_upsert_failed", {
        err: String(err),
        bookingId,
      });
    }
  }

  const updatedFacts = calendarFactsToRecord({
    ...existing,
    sequence: nextSequence,
    title,
    startIso,
    durationMinutes,
    attendeeEmails,
    location,
    description,
    ...(bookingId ? { bookingId } : {}),
  });

  await mergeCollectedFacts(factsConversationId, {
    ...updatedFacts,
    pending_reschedule_request: null,
  });

  if (factsConversationId !== ctx.conversationId) {
    await mergeCollectedFacts(ctx.conversationId, {
      pending_reschedule_request: null,
    });
  }

  // Remember an override so the next turn does not re-litigate working hours on
  // a slot the provider already forced through.
  if (opts?.forceApprove && !customerInitiated) {
    const approval = {
      startIso,
      durationMinutes,
      customerKey: calendarCustomerKey({
        name: customerLabel,
        email: attendeeEmails[0],
      }),
      overrideApproved: true,
      approvedAt: anchor.toISOString(),
      approvedByActorId: ctx.actorId,
    };
    try {
      await recordSchedulingApproval(ctx.conversationId, approval);
      if (factsConversationId !== ctx.conversationId) {
        await recordSchedulingApproval(factsConversationId, approval);
      }
    } catch (err) {
      logger.warn("reschedule_calendar_invite.approval_save_failed", {
        err: String(err),
      });
    }
  }

  const when = formatTimeInTz(startIso, timezone);

  // Fan out to provider + per-booking crew for both customer- and
  // provider-initiated success. Idempotency key is shared so a
  // retry does not double-text the crew.
  if (bookingId) {
    await notifyScheduleChange({
      tenantId: ctx.tenantId,
      bookingId,
      kind: "reschedule",
      summary: customerInitiated
        ? `${customerLabel}'s visit was moved to ${when}.`
        : `${customerLabel}'s visit was moved to ${when} (provider update).`,
      sourceConversationId: ctx.conversationId,
      customerActorId: customerInitiated ? ctx.actorId : undefined,
      idempotencyKey: `reschedule-success:${bookingId}:${startIso}`,
      // Provider already knows when they initiated the change.
      skipProvider: !customerInitiated,
    });
  }

  if (customerInitiated) {
    return `Done. Your visit is now scheduled for ${when}. An updated calendar invite is on its way.`;
  }

  return formatRescheduleConfirmation(customerLabel, startIso, timezone);
}
