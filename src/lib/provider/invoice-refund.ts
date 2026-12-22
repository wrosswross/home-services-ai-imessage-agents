// Refunds on an invoice, as the owner agent reads them. Village keeps the
// invoice status at "paid" after a refund (public.invoices.refunded_cents and
// refunded_at), so every tool that describes an invoice adds
// this line. Without it Vinny told Avery "I can't see any refund" for VLG-0039
// while the app had refunded it.

export type InvoiceRefundFields = {
  totalCents: number;
  tipCents?: number | null;
  refundedCents?: number | null;
  refundedAt?: Date | null;
};

export type InvoiceRefundState = "none" | "partial" | "full";

export function invoiceRefundState(invoice: InvoiceRefundFields): InvoiceRefundState {
  const refunded = invoice.refundedCents ?? 0;
  if (refunded <= 0) return "none";
  // A card refund can include the tip taken with it.
  const charged = invoice.totalCents + (invoice.tipCents ?? 0);
  return refunded >= charged ? "full" : "partial";
}

function dollars(cents: number): string {
  return cents % 100 === 0
    ? `$${(cents / 100).toLocaleString("en-US")}`
    : `$${(cents / 100).toFixed(2)}`;
}

/** Refunds are real instants: print the day in the provider's zone. */
function refundDay(at: Date, timeZone: string): string {
  return at.toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone });
}

/**
 * "refunded in full ($1.00) on Nov 29" / "$25 refunded on Nov 29, $75 kept".
 * Null when nothing was refunded.
 */
export function describeInvoiceRefund(
  invoice: InvoiceRefundFields,
  timeZone = "UTC",
): string | null {
  const state = invoiceRefundState(invoice);
  if (state === "none") return null;
  const refunded = invoice.refundedCents ?? 0;
  const on = invoice.refundedAt ? ` on ${refundDay(invoice.refundedAt, timeZone)}` : "";
  if (state === "full") return `refunded in full (${dollars(refunded)})${on}`;
  const kept = invoice.totalCents + (invoice.tipCents ?? 0) - refunded;
  return `${dollars(refunded)} refunded${on}, ${dollars(kept)} kept`;
}
