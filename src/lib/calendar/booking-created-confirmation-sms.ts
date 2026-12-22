// Immediate booking-confirmation SMS for comms/booking.created.
// Uses smsBodyOverride only. Destination comes from the tenant-owned booking.
// Calendar invites and T-24h / reminder / status / review templates stay canonical.

import { loadBookingCustomerPhone } from "@/lib/calendar/booking-customer-phone";
import type { BookingLifecycleEventData } from "@/lib/calendar/booking-invite-dispatch";
import { parseBookingSmsBodyOverride } from "@/lib/calendar/booking-sms-override";
import { notifyCustomerBooking } from "@/lib/delivery/notify-customer-booking";
import { logger } from "@/lib/logger";

export type BookingCreatedSmsResult =
  | { status: "sent" }
  | { status: "skipped"; reason: string };

export function bookingCreatedSmsIdempotencyKey(bookingId: string): string {
  return `booking-created-sms:${bookingId}`;
}

/**
 * Send the edited confirmation SMS for a booking.created event.
 * Missing override keeps the legacy invite-only path. Invalid override is
 * skipped, never used as a generic relay, and never logged.
 */
export async function dispatchBookingCreatedConfirmationSms(
  data: BookingLifecycleEventData,
): Promise<BookingCreatedSmsResult> {
  const parsed = parseBookingSmsBodyOverride(data.smsBodyOverride);
  if (!parsed.ok) {
    logger.warn("booking_confirmation.invalid_override", {
      bookingId: data.bookingId,
      reason: parsed.error,
    });
    return { status: "skipped", reason: parsed.error };
  }
  if (parsed.value === undefined) {
    return { status: "skipped", reason: "no_override" };
  }

  const tenantId = data.providerProfileId;
  const phone = await loadBookingCustomerPhone(tenantId, data.bookingId);
  if (!phone) {
    return { status: "skipped", reason: "no_customer_phone" };
  }

  const result = await notifyCustomerBooking({
    tenantId,
    phoneE164: phone,
    body: parsed.value,
    idempotencyKey: bookingCreatedSmsIdempotencyKey(data.bookingId),
    kind: "booking_confirmed",
    bookingId: data.bookingId,
  });

  if (!result.ok) {
    if (result.reason === "sms_suppressed" || result.reason === "invalid_phone") {
      logger.info("booking_confirmation.sms_skipped", {
        bookingId: data.bookingId,
        reason: result.reason,
      });
      return { status: "skipped", reason: result.reason };
    }
    logger.warn("booking_confirmation.sms_failed", {
      bookingId: data.bookingId,
      reason: result.reason,
    });
    throw new Error(`booking confirmation sms failed: ${result.reason}`);
  }

  logger.info("booking_confirmation.created_sent", {
    bookingId: data.bookingId,
  });
  return { status: "sent" };
}
