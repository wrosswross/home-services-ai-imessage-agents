// Text the customer their appointment when the agent books it.
//
// send_calendar_invite emails a .ics and deliberately does not emit
// comms/booking.created (the agent already sent the invite, and emitting would
// double-email). The side effect was that the only confirmation a customer ever
// received was an email, so "schedule Avery and let him know" left Village
// offering to text as a separate step. This closes that without touching the
// email path.
//
// Not used in a customer_group: there the reply in the thread IS the
// confirmation, and a second SMS would just repeat it.

import { instantToWallClock } from "@/lib/scheduling/wall-clock";
import { loadBookingCustomerPhone } from "@/lib/calendar/booking-customer-phone";
import { notifyCustomerBooking } from "@/lib/delivery/notify-customer-booking";
import { logger } from "@/lib/logger";
import { formatCustomerAppointmentInstant } from "@/lib/scheduling/format-customer-appointment";

export type AgentBookingSmsResult =
  | { status: "sent"; phoneE164: string }
  | { status: "skipped"; reason: string };

/** Keyed by slot so a reschedule can text again, but a retry cannot double-send. */
export function agentBookingConfirmationKey(
  bookingId: string,
  startIso: string,
): string {
  return `agent-booking-confirm:${bookingId}:${startIso}`;
}

export function buildAgentBookingConfirmationBody(opts: {
  startIso: string;
  timezone: string;
  businessName?: string | null;
  location?: string | null;
}): string {
  const when = formatCustomerAppointmentInstant(opts.startIso, {
    timezone: opts.timezone,
  });
  const business = opts.businessName?.trim();
  const lines = [
    business
      ? `You're on the calendar with ${business} for ${when}.`
      : `You're on the calendar for ${when}.`,
  ];
  if (opts.location?.trim()) lines.push(`Where: ${opts.location.trim()}`);
  lines.push("Reply here if you need to change anything.");
  return lines.join("\n");
}

/**
 * Send the confirmation text. Fail-soft in every branch: the booking and the
 * emailed invite already succeeded by the time this runs, so a missing phone or
 * a suppressed number must never read as a failed booking.
 */
export async function textCustomerBookingConfirmation(opts: {
  tenantId: string;
  bookingId: string;
  startIso: string;
  timezone: string;
  businessName?: string | null;
  location?: string | null;
  /** Known phone (e.g. a group participant); otherwise read off the booking. */
  customerPhone?: string | null;
  /** The owner asked to send this one with their setting off. */
  ownerRequested?: boolean;
}): Promise<AgentBookingSmsResult> {
  try {
    const phone =
      opts.customerPhone?.trim() ||
      (await loadBookingCustomerPhone(opts.tenantId, opts.bookingId));
    if (!phone) return { status: "skipped", reason: "no_customer_phone" };

    const result = await notifyCustomerBooking({
      tenantId: opts.tenantId,
      phoneE164: phone,
      body: buildAgentBookingConfirmationBody({
        startIso: opts.startIso,
        timezone: opts.timezone,
        businessName: opts.businessName,
        location: opts.location,
      }),
      idempotencyKey: agentBookingConfirmationKey(opts.bookingId, opts.startIso),
      kind: "booking_confirmed",
      bookingId: opts.bookingId,
      slot: instantToWallClock(new Date(opts.startIso), opts.timezone).toISOString(),
      ...(opts.ownerRequested ? { ownerRequested: true } : {}),
    });

    if (!result.ok) {
      logger.info("agent_booking_confirmation.skipped", {
        tenantId: opts.tenantId,
        bookingId: opts.bookingId,
        reason: result.reason,
      });
      return { status: "skipped", reason: result.reason };
    }
    return { status: "sent", phoneE164: phone };
  } catch (err) {
    logger.warn("agent_booking_confirmation.failed", {
      tenantId: opts.tenantId,
      bookingId: opts.bookingId,
      err: err instanceof Error ? err.message : String(err),
    });
    return { status: "skipped", reason: "error" };
  }
}
