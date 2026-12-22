import { inngest } from "@/inngest/client";
import { sendInvoiceDocument } from "@/lib/inbox/send-document";

export type InvoicePaidReceiptEventData = {
  invoiceId: string;
  providerProfileId: string;
  paymentTransitionId: string;
  /**
   * "none" when the owner only logged a payment the customer already made
   *: the paid event still cancels reminders, but no receipt
   * goes out and the invoice is not marked sent.
   */
  customerMessage?: "none";
  /** Village's turn-off link for an automatic charge; appended to the receipt text. */
  autopayOffUrl?: string;
  /** Last 4 of the card an automatic charge used; the receipt text names it. */
  autopayCardLast4?: string;
  /** What an automatic charge took from the card, in cents; the receipt says it. */
  autopayChargedCents?: number;
};

export async function deliverInvoicePaidReceipt(data: InvoicePaidReceiptEventData) {
  if (data.customerMessage === "none") return { skipped: "owner_logged_payment" as const };
  return sendInvoiceDocument(data.providerProfileId, data.invoiceId, null, {
    receiptTransitionId: data.paymentTransitionId,
    ...(data.autopayOffUrl ? { autopayOffUrl: data.autopayOffUrl } : {}),
    ...(data.autopayCardLast4 ? { autopayCardLast4: data.autopayCardLast4 } : {}),
    ...(data.autopayChargedCents ? { autopayChargedCents: data.autopayChargedCents } : {}),
  });
}

/**
 * Deliver the paid invoice as a receipt. Village owns the payment transition;
 * comms owns channel policy, rendering, group-first delivery, and outcomes.
 */
export const invoicePaidReceipt = inngest.createFunction(
  { id: "invoice-paid-receipt", retries: 3 },
  { event: "comms/invoice.paid" },
  async ({ event, step }) => {
    return step.run("deliver-paid-receipt", () =>
      deliverInvoicePaidReceipt(event.data as InvoicePaidReceiptEventData),
    );
  },
);
