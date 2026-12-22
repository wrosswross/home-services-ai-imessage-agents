// The marker on an invoice Village made from a booking page prepayment
//. Stored in `Invoice.sentVia`: the customer saw and
// paid it on the booking page, not through a Village send. No migration.
//
// Counting rule: the money counts in Collected like any paid invoice, but the
// job counts only through its booking (when the work is done), never through
// this invoice, so a job prepaid in one month and done in the next counts
// once, and a cancelled prepaid booking is not a job done.

export const PREPAYMENT_SENT_VIA = "booking_prepayment";

/** Whether an invoice is a booking page prepayment. */
export function isPrepaymentInvoice(invoice: { sentVia?: string | null }): boolean {
  return invoice.sentVia === PREPAYMENT_SENT_VIA;
}
