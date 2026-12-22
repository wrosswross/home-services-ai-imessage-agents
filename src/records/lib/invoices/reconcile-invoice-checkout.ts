import type Stripe from "stripe";
import { prisma } from "@/records/lib/prisma";
import { recordInvoicePaid } from "@/records/lib/invoices/record-invoice-paid";
import {
  isBookingEligibleForPaidOut,
  tipCentsFromCheckoutSession,
} from "@/records/lib/invoices/booking-paid-out";

export type ReconcileInvoiceCheckoutResult =
  | { status: "ignored"; reason: string }
  | { status: "pending"; invoiceId?: string }
  | { status: "processing"; invoiceId: string }
  | { status: "paid"; invoiceId: string; alreadyPaid: boolean };

type CheckoutSessionLike = Pick<
  Stripe.Checkout.Session,
  "id" | "metadata" | "payment_status" | "payment_intent" | "amount_total" | "status"
>;

function paymentIntentId(session: CheckoutSessionLike): string | null {
  return typeof session.payment_intent === "string" ? session.payment_intent : null;
}

/**
 * Idempotent Stripe Checkout reconciliation for Village invoice payments.
 *
 * Used by the account webhook, Connect webhook, and customer success confirm.
 * Marks paid only when `payment_status === "paid"`. A completed session that is
 * not yet paid (e.g. delayed bank methods) stays `processing`, never "paid".
 *
 * On success: sets invoice paid fields, advances linked booking to `paid_out`,
 * and invokes `recordInvoicePaid` exactly once per call (safe under retries via
 * notification / Inngest dedup).
 */
export async function reconcileInvoiceCheckoutSession(
  session: CheckoutSessionLike,
): Promise<ReconcileInvoiceCheckoutResult> {
  const purpose = session.metadata?.purpose;
  const invoiceId = session.metadata?.villageInvoiceId;
  const invoiceToken = session.metadata?.villageInvoiceToken;

  if (purpose !== "invoice_payment") {
    return { status: "ignored", reason: "not_invoice_payment" };
  }
  if (!invoiceId && !invoiceToken) {
    return { status: "ignored", reason: "missing_invoice_identity" };
  }

  const invoice = await prisma.invoice.findFirst({
    where: invoiceId ? { id: invoiceId } : { token: invoiceToken },
    select: {
      id: true,
      status: true,
      totalCents: true,
      bookingId: true,
      tipCents: true,
    },
  });

  if (!invoice) {
    return { status: "ignored", reason: "invoice_not_found" };
  }

  if (session.payment_status !== "paid") {
    // Persist session linkage so the provider UI can poll the same Checkout.
    await prisma.invoice.update({
      where: { id: invoice.id },
      data: {
        paymentSource: "stripe",
        stripeCheckoutSessionId: session.id,
        stripePaymentIntentId: paymentIntentId(session),
      },
    });

    if (session.status === "complete") {
      return { status: "processing", invoiceId: invoice.id };
    }
    return { status: "pending", invoiceId: invoice.id };
  }

  const tipCents = tipCentsFromCheckoutSession(session, invoice.totalCents);
  const alreadyPaid = invoice.status === "paid";
  const piId = paymentIntentId(session);

  await prisma.$transaction(async (tx) => {
    if (!alreadyPaid) {
      await tx.invoice.update({
        where: { id: invoice.id },
        data: {
          status: "paid",
          paidAt: new Date(),
          paymentSource: "stripe",
          tipCents,
          stripeCheckoutSessionId: session.id,
          stripePaymentIntentId: piId,
        },
      });
    } else {
      await tx.invoice.update({
        where: { id: invoice.id },
        data: {
          paymentSource: "stripe",
          tipCents,
          stripeCheckoutSessionId: session.id,
          stripePaymentIntentId: piId,
        },
      });
    }

    if (invoice.bookingId) {
      const booking = await tx.booking.findUnique({
        where: { id: invoice.bookingId },
        select: { id: true, status: true },
      });
      if (booking && isBookingEligibleForPaidOut(booking.status)) {
        await tx.booking.update({
          where: { id: booking.id },
          data: { status: "paid_out" },
        });
      }
    }
  });

  // Exactly once per reconciliation call; cross-path retries are deduped inside.
  await recordInvoicePaid(invoice.id);

  return { status: "paid", invoiceId: invoice.id, alreadyPaid };
}
