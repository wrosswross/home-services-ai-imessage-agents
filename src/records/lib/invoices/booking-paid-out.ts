/** Booking statuses that advance to paid_out when the linked invoice is paid. */
export const BOOKING_STATUSES_TO_PAID_OUT = [
  "accepted",
  "escrow_funded",
  "in_progress",
  "completed",
  "confirmed",
] as const;

export type BookingPaidOutEligibleStatus = (typeof BOOKING_STATUSES_TO_PAID_OUT)[number];

export function isBookingEligibleForPaidOut(status: string): boolean {
  return (BOOKING_STATUSES_TO_PAID_OUT as readonly string[]).includes(status);
}

/** Resolve tip cents from a completed Checkout Session metadata / amount. */
export function tipCentsFromCheckoutSession(
  session: { metadata?: Record<string, string> | null; amount_total?: number | null },
  invoiceTotalCents: number,
): number {
  const fromMeta = Number(session.metadata?.villageTipCents);
  if (Number.isInteger(fromMeta) && fromMeta >= 0) {
    return fromMeta;
  }
  if (typeof session.amount_total === "number") {
    return Math.max(session.amount_total - invoiceTotalCents, 0);
  }
  return 0;
}
