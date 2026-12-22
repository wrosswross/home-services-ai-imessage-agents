/**
 * Stable contracts a field-payment UI should consume.
 *
 * - QR encodes the public invoice page URL (customer pays from that page).
 * - Checkout without `payment_method_types` enables card + Apple Pay / Google Pay.
 * - Delayed methods stay `processing` until Stripe reports `payment_status=paid`.
 */

export type FieldPaymentUiStatus = "waiting" | "processing" | "paid";

/** Public customer-facing invoice URL encoded in the field QR. */
export function publicInvoicePayUrl(origin: string, token: string): string {
  const base = origin.replace(/\/$/, "");
  return `${base}/invoices/${token}`;
}

/**
 * Map a Stripe Checkout Session to the provider-facing payment UI state.
 * Never treat a completed-but-unpaid session as Payment Received.
 */
export function fieldPaymentStatusFromCheckoutSession(session: {
  status?: string | null;
  payment_status?: string | null;
}): FieldPaymentUiStatus | "pending" {
  if (session.payment_status === "paid") return "paid";
  if (session.status === "complete") return "processing";
  if (session.status === "open") return "waiting";
  return "pending";
}

/** Map a Village invoice row to the provider-facing payment UI state. */
export function fieldPaymentStatusFromInvoice(invoice: {
  status: string;
  paidAt?: Date | string | null;
  stripeCheckoutSessionId?: string | null;
}): FieldPaymentUiStatus | "waiting" {
  if (invoice.status === "paid" || invoice.paidAt != null) return "paid";
  if (
    invoice.stripeCheckoutSessionId &&
    (invoice.status === "sent" || invoice.status === "viewed" || invoice.status === "overdue")
  ) {
    // Session exists but invoice not paid yet: delayed method / in-flight.
    return "processing";
  }
  if (invoice.status === "sent" || invoice.status === "viewed" || invoice.status === "overdue") {
    return "waiting";
  }
  return "waiting";
}
