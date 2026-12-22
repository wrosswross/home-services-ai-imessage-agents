/**
 * How much of a paid invoice went back to the customer.
 * Village keeps the invoice status at `paid` after a refund (the payment did
 * happen); every owner surface reads this instead so a refund never looks
 * like money still in hand.
 */
export type InvoiceRefundState = "none" | "partial" | "full";

export function invoiceRefundState(invoice: {
  totalCents: number;
  tipCents?: number | null;
  refundedCents?: number | null;
}): InvoiceRefundState {
  const refunded = invoice.refundedCents ?? 0;
  if (refunded <= 0) return "none";
  // A card refund can include the tip taken with it.
  const charged = invoice.totalCents + (invoice.tipCents ?? 0);
  return refunded >= charged ? "full" : "partial";
}

/** The status word an owner sees: Refunded / Partly refunded win over Paid. */
export function invoiceDisplayStatus<S extends string>(invoice: {
  status: S;
  totalCents: number;
  tipCents?: number | null;
  refundedCents?: number | null;
}): S | "refunded" | "partly_refunded" {
  const state = invoiceRefundState(invoice);
  if (state === "full") return "refunded";
  if (state === "partial") return "partly_refunded";
  return invoice.status;
}
