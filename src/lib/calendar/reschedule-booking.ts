// Reschedule a booked job that has no calendar-invite facts on this thread
// (created in the dashboard, or by another thread). Without this fallback the
// agent was told "no active invite, use send_calendar_invite" and booked a
// second job instead of moving the real one.

import type { Ctx } from "@/lib/resolver";
import { calendarCustomerKey, mergeCollectedFacts } from "@/lib/calendar/calendar-facts";
import { notifyScheduleChange } from "@/lib/calendar/notify-schedule-change";
import { recordSchedulingApproval } from "@/lib/calendar/scheduling-approval";
import {
  describeUpcomingBooking,
  findUpcomingCustomerBookings,
  groupCustomerScope,
  type ThreadCustomerScope,
  type UpcomingCustomerBooking,
} from "@/lib/calendar/thread-customer-bookings";
import { isEvalMode } from "@/lib/delivery/is-eval-mode";
import { inngest } from "@/lib/inngest";
import { logger } from "@/lib/logger";
import {
  getBookingsInRange,
  getRecurringAvailability,
} from "@/lib/provider/provider-data";
import { updateBookingScheduledAt, VillageJobWriteError } from "@/lib/provider/public-write";
import { formatCustomerAppointmentInstant } from "@/lib/scheduling/format-customer-appointment";
import {
  checkSlotAvailability,
  type SlotCheckResult,
} from "@/lib/scheduling/slot-availability";
import {
  instantToWallClock,
  wallClockDateAt,
  wallClockDayWindow,
} from "@/lib/scheduling/wall-clock";
import type { NormalizedRescheduleInput } from "@/lib/tools/provider/normalize-calendar-invite-input";

export const NO_UPCOMING_BOOKING_MESSAGE =
  "No upcoming booking found for this customer on this thread. " +
  "Ask the provider which job they mean. " +
  "Do not create a new visit unless they ask for an additional one.";

/** Working-hours and conflict check shared with the invite reschedule path. */
export async function checkRescheduleSlot(opts: {
  tenantId: string;
  startIso: string;
  durationMinutes: number;
  timezone: string;
  excludeBookingId?: string;
}): Promise<SlotCheckResult> {
  // Stored slots are wall-clock digits: fetch the proposed time's calendar
  // day in the provider's zone (not the server's), with half a day of
  // margin for a late or early job whose buffer reaches into it.
  const day = wallClockDayWindow(wallClockDateAt(opts.startIso, opts.timezone));
  const dayStart = new Date(day.dayStart.getTime() - 12 * 60 * 60 * 1000);
  const dayEnd = new Date(day.dayEnd.getTime() + 12 * 60 * 60 * 1000);

  const [availability, bookings] = await Promise.all([
    getRecurringAvailability(opts.tenantId),
    getBookingsInRange(opts.tenantId, dayStart, dayEnd),
  ]);

  return checkSlotAvailability(
    { startIso: opts.startIso, durationMinutes: opts.durationMinutes },
    availability,
    bookings,
    opts.timezone,
    opts.excludeBookingId,
  );
}

type RescheduleBookingOpts = {
  forceApprove?: boolean;
  /** Pick one visit when the customer has several (from the candidate list). */
  bookingId?: string;
  /** provider_dm: whose job, when the thread is not about one customer. */
  customerName?: string;
  customerInitiated: boolean;
  timezone: string;
  businessName: string | null;
  /** The thread's collected facts (already loaded by the caller). */
  facts: Record<string, unknown>;
  /** The owner already answered Village's question about the time. */
  confirmUnusual?: boolean;
  /** The customer agreed to move a slot they picked themselves. */
  acceptedConsent?: boolean;
};

const stringFact = (value: unknown): string | null =>
  typeof value === "string" && value.trim() ? value.trim() : null;

/**
 * Which customer this thread means. A group is about the customer in the room;
 * the provider's 1:1 needs a named customer, an explicit booking, or the
 * booking a pending customer request already points at.
 */
async function resolveScope(
  ctx: Ctx,
  opts: RescheduleBookingOpts,
): Promise<ThreadCustomerScope | null> {
  const factBookingId = stringFact(opts.facts.booking_id);

  if (ctx.mode === "customer_group") {
    const scope = await groupCustomerScope(ctx.conversationId);
    return { ...scope, bookingIds: factBookingId ? [factBookingId] : [] };
  }

  if (ctx.mode === "provider_dm") {
    if (opts.bookingId) return { phones: [], emails: [], bookingIds: [opts.bookingId] };
    const pending = opts.facts.pending_reschedule_request as
      | Record<string, unknown>
      | null
      | undefined;
    const pendingBookingId = stringFact(pending?.bookingId);
    if (pendingBookingId) {
      return { phones: [], emails: [], bookingIds: [pendingBookingId] };
    }
    if (opts.customerName?.trim()) {
      return { phones: [], emails: [], customerName: opts.customerName };
    }
  }

  return null;
}

/** The one booking to move, or why there is not exactly one. */
function pickBooking(
  candidates: UpcomingCustomerBooking[],
  opts: RescheduleBookingOpts,
):
  | { kind: "one"; booking: UpcomingCustomerBooking }
  | { kind: "none" }
  | { kind: "many"; candidates: UpcomingCustomerBooking[] } {
  if (opts.bookingId) {
    const picked = candidates.find((booking) => booking.id === opts.bookingId);
    if (picked) return { kind: "one", booking: picked };
    return candidates.length > 0 ? { kind: "many", candidates } : { kind: "none" };
  }
  if (candidates.length === 1) return { kind: "one", booking: candidates[0]! };
  if (candidates.length === 0) return { kind: "none" };
  // An earlier turn on this thread already settled which job it is about.
  const factBookingId = stringFact(opts.facts.booking_id);
  const remembered = candidates.find((booking) => booking.id === factBookingId);
  if (remembered) return { kind: "one", booking: remembered };
  return { kind: "many", candidates };
}

function customerLabelFor(booking: UpcomingCustomerBooking): string {
  return booking.customerName?.trim() || "the customer";
}

export async function rescheduleUpcomingBooking(
  ctx: Ctx,
  normalized: NormalizedRescheduleInput,
  opts: RescheduleBookingOpts,
): Promise<string> {
  const { customerInitiated, timezone } = opts;
  const scope = await resolveScope(ctx, opts);
  if (!scope) {
    if (customerInitiated) {
      return "I don't see an active appointment on this thread to reschedule.";
    }
    return ctx.mode === "provider_dm"
      ? "No active calendar invite on this thread. Ask the provider whose job to move, " +
          "then call reschedule_calendar_invite again with customerName. " +
          "Do not create a new visit unless they ask for an additional one."
      : NO_UPCOMING_BOOKING_MESSAGE;
  }

  const anchor = new Date();
  const candidates = await findUpcomingCustomerBookings(
    ctx.tenantId,
    scope,
    instantToWallClock(anchor, timezone),
  );
  const pick = pickBooking(candidates, opts);

  if (pick.kind === "none") {
    return customerInitiated
      ? "I don't see an upcoming visit for you on this thread to reschedule."
      : NO_UPCOMING_BOOKING_MESSAGE;
  }

  if (pick.kind === "many") {
    const lines = pick.candidates.map(
      (booking) => `- ${describeUpcomingBooking(booking, timezone)} (bookingId: ${booking.id})`,
    );
    return (
      `Nothing was moved. There is more than one upcoming visit:\n${lines.join("\n")}\n` +
      "Ask which visit they mean, then call reschedule_calendar_invite again with that bookingId."
    );
  }

  const booking = pick.booking;
  const startIso = normalized.startIso;
  const durationMinutes = normalized.durationMinutes ?? booking.durationMinutes;
  const customerLabel = customerLabelFor(booking);
  const when = formatCustomerAppointmentInstant(startIso, { timezone });

  // A customer never gets to force a conflicting slot through; the provider does.
  const skipCheck = opts.forceApprove === true && !customerInitiated;
  if (!skipCheck) {
    const slotCheck = await checkRescheduleSlot({
      tenantId: ctx.tenantId,
      startIso,
      durationMinutes,
      timezone,
      excludeBookingId: booking.id,
    });

    if (slotCheck.status !== "ok") {
      const pendingRequest = {
        startIso,
        durationMinutes,
        title: booking.serviceLabel,
        bookingId: booking.id,
        reason: slotCheck.reason,
        status: slotCheck.status,
        requestedAt: anchor.toISOString(),
        customerLabel,
      };

      if (customerInitiated) {
        await notifyScheduleChange({
          tenantId: ctx.tenantId,
          bookingId: booking.id,
          kind: "reschedule",
          summary:
            `${customerLabel} asked to move their visit to ${when}. ` +
            `${slotCheck.reason} Reply with what you'd like to do.`,
          sourceConversationId: ctx.conversationId,
          customerActorId: ctx.actorId,
          pendingRequest,
          idempotencyKey: `reschedule-conflict:${ctx.conversationId}:${startIso}`,
        });
        await mergeCollectedFacts(ctx.conversationId, { booking_id: booking.id });
        return (
          `That time (${when}) isn't available on the schedule. ` +
          `I've asked ${opts.businessName ?? "your provider"} and will follow up once they confirm.`
        );
      }

      await mergeCollectedFacts(ctx.conversationId, {
        booking_id: booking.id,
        pending_reschedule_request: pendingRequest,
      });
      return (
        `Can't auto-move to ${when}: ${slotCheck.reason} ` +
        `Tell me if you want to override or pick another time.`
      );
    }
  }

  // bookings.scheduled_at holds the provider's clock face in UTC digits.
  const scheduledAt = instantToWallClock(startIso, timezone);
  try {
    await updateBookingScheduledAt(ctx.tenantId, booking.id, scheduledAt, {
      durationMinutes,
      // A provider override is their decision; a customer moving their own
      // visit is their consent.
      confirmUnusual: opts.forceApprove === true || opts.confirmUnusual === true,
      acceptedConsent:
        customerInitiated || opts.forceApprove === true || opts.acceptedConsent === true,
    });
  } catch (err) {
    if (!(err instanceof VillageJobWriteError)) throw err;
    logger.warn("reschedule_booking.village_refused", { bookingId: booking.id, code: err.code });
    if (!customerInitiated) return err.message;
    // P2: only tell the customer the provider knows once they actually do.
    await notifyScheduleChange({
      tenantId: ctx.tenantId,
      bookingId: booking.id,
      kind: "reschedule",
      summary:
        `${customerLabel} asked to move their visit to ${when}, ` +
        "but it needs your OK before it moves. Reply with what you'd like to do.",
      sourceConversationId: ctx.conversationId,
      customerActorId: ctx.actorId,
      idempotencyKey: `reschedule-refused:${ctx.conversationId}:${startIso}`,
    });
    await mergeCollectedFacts(ctx.conversationId, { booking_id: booking.id });
    return (
      `I couldn't move that visit just yet. I've let ${opts.businessName ?? "your provider"} know ` +
      "and will follow up once they confirm."
    );
  }

  await mergeCollectedFacts(ctx.conversationId, {
    booking_id: booking.id,
    pending_reschedule_request: null,
  });

  if (opts.forceApprove && !customerInitiated) {
    try {
      await recordSchedulingApproval(ctx.conversationId, {
        startIso,
        durationMinutes,
        customerKey: calendarCustomerKey({
          name: booking.customerName,
          email: booking.customerEmail,
        }),
        overrideApproved: true,
        approvedAt: anchor.toISOString(),
        approvedByActorId: ctx.actorId,
      });
    } catch (err) {
      logger.warn("reschedule_booking.approval_save_failed", { err: String(err) });
    }
  }

  const scheduledAtIso = scheduledAt.toISOString();
  // Same key booking-reschedule-notify uses for this move, so the event below
  // does not text the provider and crew a second time.
  const idempotencyKey = `reschedule-success:${booking.id}:${scheduledAtIso}`;
  await notifyScheduleChange({
    tenantId: ctx.tenantId,
    bookingId: booking.id,
    kind: "reschedule",
    summary: customerInitiated
      ? `${customerLabel}'s visit was moved to ${when}.`
      : `${customerLabel}'s visit was moved to ${when} (provider update).`,
    sourceConversationId: ctx.conversationId,
    customerActorId: customerInitiated ? ctx.actorId : undefined,
    idempotencyKey,
    skipProvider: !customerInitiated,
  });

  // The dashboard's own move path: the customer gets the updated .ics (or a
  // first invite when none went out), plus the same-day text.
  // Skipped under eval: there is no local worker, so the event would reach the
  // deployed one and message the eval tenant's fixture contacts for real.
  try {
    if (!isEvalMode()) await inngest.send({
      id: `agent-booking-rescheduled:${booking.id}:${scheduledAtIso}`,
      name: "comms/booking.rescheduled",
      data: {
        bookingId: booking.id,
        providerProfileId: ctx.tenantId,
        customerEmail: booking.customerEmail,
        scheduledAt: scheduledAtIso,
        durationMin: durationMinutes,
        address: booking.address,
        service: booking.serviceLabel,
        previousScheduledAt: booking.scheduledAt.toISOString(),
      },
    });
  } catch (err) {
    logger.warn("reschedule_booking.event_emit_failed", {
      err: String(err),
      bookingId: booking.id,
    });
  }

  if (customerInitiated) {
    return booking.customerEmail
      ? `Done. Your visit is now scheduled for ${when}. An updated calendar invite is on its way.`
      : `Done. Your visit is now scheduled for ${when}.`;
  }
  return booking.customerEmail
    ? `Moved ${customerLabel} to ${when}, invite updated.`
    : `OK: Moved ${customerLabel} to ${when}. No email on file, so no calendar invite was sent.`;
}
