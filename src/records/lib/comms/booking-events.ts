// Emits booking lifecycle events to Inngest so the messaging side's service can
// send agent-mail calendar invites. This module is the single
// source of truth for the event names + payloads; every booking create / cancel
// / reschedule path calls into here.
//
// MIRRORS the fire-and-forget pattern used for `comms/provider.onboarded`
// (src/app/api/onboarding/provider/profile/route.ts): a comms hiccup must never
// fail the underlying booking write, so each emit swallows its own errors.
//
// Schedule-a-job dispatch uses `sendBookingCreatedChecked` so the form can
// report acceptance. Same Inngest event `id` as fire-and-forget create, so a
// retry of the same booking cannot schedule a second booking.created run.

import {
  inngest,
  type BookingLifecycleEventData,
  type BookingRescheduledEventData,
} from "@/records/inngest/client";

/**
 * Inngest event id for the one booking.created transition. Same convention as
 * `receipt:${invoiceId}:paid-v1` on invoice.paid: retries reuse this identity
 * and Inngest deduplicates.
 */
export function bookingCreatedEventId(bookingId: string): string {
  return `booking-created:${bookingId}`;
}

function eventWasAccepted(result: unknown): boolean {
  if (!result || typeof result !== "object") return false;
  const ids = (result as { ids?: unknown }).ids;
  return Array.isArray(ids) && ids.length > 0 && ids.every((id) => typeof id === "string");
}

async function send(
  name: "comms/booking.rescheduled" | "comms/booking.cancelled",
  data: BookingLifecycleEventData | BookingRescheduledEventData,
): Promise<void> {
  try {
    // The discriminated event map makes a single send() call awkward to type,
    // so we narrow per-event in the public helpers below and cast here.
    await inngest.send({ name, data } as Parameters<typeof inngest.send>[0]);
  } catch (err) {
    // Logged at error level with the booking id: a swallowed emit is exactly
    // how "the customer never got a calendar invite" happens, and without the
    // id there is nothing to correlate against Inngest run history.
    console.error(`[comms] Failed to emit ${name} for booking ${data.bookingId}:`, err);
  }
}

/**
 * Send comms/booking.created and report whether Inngest accepted it.
 * Never throws. Callers that must not fail a booking write can ignore
 * `accepted`. Dispatch must not. Logs the booking id only: never the SMS body.
 */
export async function sendBookingCreatedChecked(
  data: BookingLifecycleEventData,
): Promise<{ accepted: boolean }> {
  try {
    const result = await inngest.send({
      id: bookingCreatedEventId(data.bookingId),
      name: "comms/booking.created",
      data,
    } as Parameters<typeof inngest.send>[0]);
    return { accepted: eventWasAccepted(result) };
  } catch (err) {
    console.error(
      `[comms] Failed to emit comms/booking.created for booking ${data.bookingId}:`,
      err,
    );
    return { accepted: false };
  }
}

/** Fire-and-forget create emit. A comms miss must not fail the booking write. */
export async function emitBookingCreated(data: BookingLifecycleEventData): Promise<void> {
  await sendBookingCreatedChecked(data);
}

/** A booking moved to a new time → send the customer an updated invite. */
export function emitBookingRescheduled(data: BookingRescheduledEventData): Promise<void> {
  return send("comms/booking.rescheduled", data);
}

/** A booking was cancelled → send the customer a cancellation. */
export function emitBookingCancelled(data: BookingLifecycleEventData): Promise<void> {
  return send("comms/booking.cancelled", data);
}
