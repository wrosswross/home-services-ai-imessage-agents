import { prisma } from "@/records/lib/prisma";
import { computeInvoiceTotals } from "@/records/lib/validations/invoice";

export type SyncDraftInvoicePriceResult =
  | { status: "updated"; invoiceId: string }
  | { status: "skipped"; reason: string };

/**
 * After a job's price changes, carry it onto the draft invoice that marking
 * the job done created, so "send invoice" bills the new amount.
 *
 * Only touches an invoice that still looks exactly as Village made it: still
 * a draft, never sent, one line at quantity 1 priced at the old job price.
 * Anything the provider has edited, or that came from a quote, is theirs, so
 * it is left alone.
 */
export async function syncDraftInvoiceToJobPrice(input: {
  bookingId: string;
  providerProfileId: string;
  previousCents: number | null;
  nextCents: number;
}): Promise<SyncDraftInvoicePriceResult> {
  if (input.previousCents == null || input.previousCents === input.nextCents) {
    return { status: "skipped", reason: "price_unchanged" };
  }

  const invoices = await prisma.invoice.findMany({
    where: { bookingId: input.bookingId, providerProfileId: input.providerProfileId },
    select: {
      id: true,
      status: true,
      sentAt: true,
      quoteId: true,
      serviceAgreementId: true,
      lineItems: { select: { id: true, unitPriceCents: true, quantity: true } },
    },
  });
  if (invoices.length !== 1) {
    return { status: "skipped", reason: invoices.length === 0 ? "no_invoice" : "many_invoices" };
  }
  const invoice = invoices[0]!;
  if (invoice.status !== "draft" || invoice.sentAt) {
    return { status: "skipped", reason: "not_an_unsent_draft" };
  }
  if (invoice.quoteId || invoice.serviceAgreementId) {
    return { status: "skipped", reason: "not_from_job_price" };
  }
  const [line] = invoice.lineItems;
  if (
    invoice.lineItems.length !== 1 ||
    !line ||
    line.quantity !== 1 ||
    line.unitPriceCents !== input.previousCents
  ) {
    return { status: "skipped", reason: "edited_by_provider" };
  }

  const totals = computeInvoiceTotals([{ unitPriceCents: input.nextCents, quantity: 1 }]);
  await prisma.$transaction([
    prisma.invoiceLineItem.update({
      where: { id: line.id },
      data: { unitPriceCents: input.nextCents, lineTotalCents: input.nextCents },
    }),
    prisma.invoice.update({
      where: { id: invoice.id },
      data: {
        subtotalCents: totals.subtotalCents,
        serviceFeeCents: totals.serviceFeeCents,
        totalCents: totals.totalCents,
      },
    }),
  ]);
  return { status: "updated", invoiceId: invoice.id };
}
