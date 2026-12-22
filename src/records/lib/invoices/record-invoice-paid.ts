import { clearPastDueAfterPayment } from "@/records/lib/autopay/clear-past-due";
import { autopayOffUrl } from "@/records/lib/autopay/turn-off-autopay";
import { invoiceCollectedCents } from "@/records/lib/invoices/tip";
import { CommsNotConfiguredError, signedCommsFetchWithRetry } from "@/records/lib/comms/server";
import { queueMetaResults } from "@/records/lib/meta/results/queue";
import { createNotification } from "@/records/lib/notifications";
import { prisma } from "@/records/lib/prisma";
import { queueQuickBooksSync } from "@/records/lib/quickbooks/queue";

/** The receipt hop for an automatic charge failed; callers retry. */
export class AutopayReceiptHopError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(`autopay receipt hop failed: ${message}`, options);
    this.name = "AutopayReceiptHopError";
  }
}

/**
 * Emits the canonical provider payment event after an invoice becomes paid.
 * The notification dedup key makes Stripe redirect and webhook confirmation
 * converge on one event.
 */
export async function recordInvoicePaid(
  invoiceId: string,
  expectedProviderProfileId?: string,
  options: {
    /**
     * The owner logged a payment the customer already made.
     * Comms gets the event for bookkeeping but must not send a receipt.
     */
    suppressCustomerMessage?: boolean;
    /** Last 4 of the saved card autopay charged; the receipt names it. */
    autopayCardLast4?: string | null;
    /**
     * What autopay took from the card (the PaymentIntent amount). The receipt
     * says exactly this, never a cash tip recorded on the side.
     */
    autopayChargedCents?: number | null;
  } = {},
) {
  const invoice = await prisma.invoice.findFirst({
    where: {
      id: invoiceId,
      ...(expectedProviderProfileId ? { providerProfileId: expectedProviderProfileId } : {}),
    },
    select: {
      id: true,
      invoiceNumber: true,
      providerProfileId: true,
      customerName: true,
      totalCents: true,
      tipCents: true,
      paymentSource: true,
      paidAt: true,
      status: true,
      autopayStatus: true,
      customerId: true,
      serviceAgreementId: true,
      providerProfile: { select: { userId: true } },
      lineItems: {
        orderBy: { sortOrder: "asc" },
        take: 1,
        select: { name: true },
      },
    },
  });

  if (!invoice || invoice.status !== "paid" || !invoice.paidAt) {
    return null;
  }

  const [earliest, paymentOrdinal] = await Promise.all([
    prisma.invoice.findFirst({
      where: {
        providerProfileId: invoice.providerProfileId,
        status: "paid",
        paidAt: { not: null },
      },
      orderBy: [{ paidAt: "asc" }, { id: "asc" }],
      select: { id: true },
    }),
    prisma.invoice.count({
      where: {
        providerProfileId: invoice.providerProfileId,
        status: "paid",
        paidAt: { not: null },
        OR: [
          { paidAt: { lt: invoice.paidAt } },
          { paidAt: invoice.paidAt, id: { lte: invoice.id } },
        ],
      },
    }),
  ]);

  const collectedCents = invoiceCollectedCents(invoice);
  const serviceName = invoice.lineItems[0]?.name?.trim() || null;
  const notification = await createNotification({
    userId: invoice.providerProfile.userId,
    type: "invoice_paid",
    title: "Invoice Paid",
    body: `${invoice.customerName} paid invoice ${invoice.invoiceNumber}.`,
    data: {
      invoice_id: invoice.id,
      invoice_number: invoice.invoiceNumber,
      collected_cents: collectedCents,
      payment_source: invoice.paymentSource,
      customer_name: invoice.customerName,
      service_name: serviceName,
      is_first_payment: earliest?.id === invoice.id,
      payment_ordinal: Math.max(paymentOrdinal, 1),
      paid_at: invoice.paidAt.toISOString(),
    },
    dedupKey: `invoice_paid:${invoice.id}`,
    pushOnCreate: true,
  });

  // An invoice has one terminal unpaid -> paid transition. Keying that transition
  // by invoice avoids a Stripe redirect/webhook race where both callers observed
  // "unpaid" and wrote slightly different paidAt timestamps. Inngest deduplicates
  // the event id, and comms persists the same identity for durable delivery.
  // A paid visit clears its plan's past_due once nothing else on it failed.
  try {
    await clearPastDueAfterPayment(invoice.id);
  } catch (error) {
    console.error("[recordInvoicePaid] could not clear past_due", error);
  }

  // A customer who came from a Meta ad sends Purchase. Never throws.
  if (invoice.customerId) await queueMetaResults(invoice.providerProfileId, "paid");
  // Its payment goes to QuickBooks once sending started. Never throws.
  await queueQuickBooksSync(invoice.providerProfileId, "invoice_paid");

  const paymentTransitionId = "paid-v1";
  // A receipt for an automatic charge is the visit's one text: it
  // says which card was charged and carries the turn-off link counsel's terms
  // promise in every payment text.
  const turnOffUrl =
    invoice.autopayStatus === "succeeded" && invoice.customerId && invoice.serviceAgreementId
      ? autopayOffUrl({
          customerId: invoice.customerId,
          serviceAgreementId: invoice.serviceAgreementId,
        })
      : null;
  try {
    const response = await signedCommsFetchWithRetry(
      invoice.providerProfileId,
      "/api/inbox/invoice-paid",
      {
        method: "POST",
        body: JSON.stringify({
          invoiceId: invoice.id,
          paymentTransitionId,
          ...(options.suppressCustomerMessage ? { customerMessage: "none" } : {}),
          ...(turnOffUrl ? { autopayOffUrl: turnOffUrl } : {}),
          ...(turnOffUrl && options.autopayCardLast4 && /^\d{4}$/.test(options.autopayCardLast4)
            ? { autopayCardLast4: options.autopayCardLast4 }
            : {}),
          ...(turnOffUrl &&
          Number.isInteger(options.autopayChargedCents) &&
          (options.autopayChargedCents ?? 0) > 0
            ? { autopayChargedCents: options.autopayChargedCents }
            : {}),
        }),
      },
    );
    if (!response.ok) {
      console.error("[recordInvoicePaid] comms receipt hop failed", response.status);
      if (turnOffUrl) throw new AutopayReceiptHopError(`comms ${response.status}`);
    }
  } catch (error) {
    if (error instanceof AutopayReceiptHopError) throw error;
    if (!(error instanceof CommsNotConfiguredError)) {
      console.error("[recordInvoicePaid] comms receipt hop failed", error);
      // An automatic charge's receipt is the text counsel's terms promise on
      // every charge: fail so the caller retries (the charge function's
      // record step, or Stripe redelivering the webhook). Every write above is
      // deduped, so a retry only re-sends the hop.
      if (turnOffUrl) throw new AutopayReceiptHopError(String(error), { cause: error });
    }
  }

  return notification;
}
