// A message about a booking goes only to that booking's customer.
// Once, Bryce's group got the notice for Bradley's job; this check is the
// last line before that happens again.

import { Prisma } from "@prisma/client";

import { normalizeRecipient } from "@/lib/gateway/dedupe";
import { prisma } from "@/lib/prisma";

export type BookingContact = {
  customerId: string | null;
  phone: string | null;
  email: string | null;
};

export type RecipientCheck =
  | { ok: true }
  | { ok: false; reason: "booking_not_found" | "other_customer"; bookingCustomer: BookingContact | null };

/** Pure: does this recipient belong to the booking? */
export function recipientMatchesBooking(input: {
  booking: BookingContact;
  customerId?: string | null;
  recipient: string;
}): boolean {
  const { booking } = input;
  if (input.customerId && booking.customerId) return input.customerId === booking.customerId;
  const wanted = normalizeRecipient(input.recipient);
  // Compare like with like: a phone against the booking's phone, an email
  // against its email. A booking with nothing on that channel can't say no.
  const onFile = input.recipient.includes("@") ? booking.email : booking.phone;
  if (!onFile?.trim()) return true;
  return normalizeRecipient(onFile) === wanted;
}

export async function loadBookingContact(
  tenantId: string,
  bookingId: string,
): Promise<BookingContact | null> {
  const rows = await prisma.$queryRaw<
    Array<{ customer_id: string | null; customer_phone: string | null; customer_email: string | null }>
  >(Prisma.sql`
    SELECT customer_id, customer_phone, customer_email
    FROM public.bookings
    WHERE id = ${bookingId}::uuid AND provider_profile_id = ${tenantId}::uuid
    LIMIT 1
  `);
  const row = rows[0];
  return row ? { customerId: row.customer_id, phone: row.customer_phone, email: row.customer_email } : null;
}

export async function checkBookingRecipient(input: {
  tenantId: string;
  bookingId: string;
  customerId?: string | null;
  recipient: string;
}): Promise<RecipientCheck> {
  const booking = await loadBookingContact(input.tenantId, input.bookingId);
  if (!booking) return { ok: false, reason: "booking_not_found", bookingCustomer: null };
  return recipientMatchesBooking({ booking, customerId: input.customerId, recipient: input.recipient })
    ? { ok: true }
    : { ok: false, reason: "other_customer", bookingCustomer: booking };
}
