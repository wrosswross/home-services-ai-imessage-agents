import { prisma } from "@/records/lib/prisma";
import { parseProviderTipCents } from "@/records/lib/invoices/tip";
import { recordInvoicePaid } from "@/records/lib/invoices/record-invoice-paid";
import { isBookingEligibleForPaidOut } from "@/records/lib/invoices/booking-paid-out";
import { isAutopayChargeUnconfirmed, isAutopayWaitingToRetry } from "@/records/lib/autopay/charge-pending";

/** How the customer paid outside Stripe. */
export const OFF_PLATFORM_PAYMENT_METHODS = [
  "cash",
  "venmo",
  "zelle",
  "check",
  "card",
  "other",
] as const;
export type OffPlatformPaymentMethod = (typeof OFF_PLATFORM_PAYMENT_METHODS)[number];

const PAYMENT_METHOD_LABEL: Record<OffPlatformPaymentMethod, string> = {
  cash: "cash",
  venmo: "Venmo",
  zelle: "Zelle",
  check: "check",
  card: "card",
  other: "another method",
};

/** "Paid by Venmo." appended once to the invoice notes. */
export function notesWithPaymentMethod(
  notes: string | null,
  method: OffPlatformPaymentMethod | null | undefined,
): string | null {
  if (!method) return notes;
  const line = `Paid by ${PAYMENT_METHOD_LABEL[method]}.`;
  const current = notes?.trim() ?? "";
  if (current.includes(line)) return notes;
  return current ? `${current}\n${line}` : line;
}

export type MarkInvoicePaidResult =
  | { ok: true }
  | { ok: false; status: number; error: string; code?: string };

/**
 * Mark a sent/viewed/overdue invoice as paid (cash/check/Venmo outside Stripe).
 * Shared by the Money pipeline move and POST /api/invoices/[id]/mark-paid.
 * Already-paid invoices are idempotent ({ ok: true }).
 */
export async function markInvoicePaid(args: {
  invoiceId: string;
  providerProfileId: string;
  tipCents?: number | null;
  /** Internal comms path for a draft intentionally created as already paid. */
  allowPreparedReceipt?: boolean;
  /**
   * Record payment on a draft that was never sent. The
   * invoice goes straight to paid; sent_at stays empty and no customer
   * message is asked for.
   */
  recordOnDraft?: boolean;
  paymentMethod?: OffPlatformPaymentMethod | null;
}): Promise<MarkInvoicePaidResult> {
  const invoice = await prisma.invoice.findFirst({
    where: { id: args.invoiceId, providerProfileId: args.providerProfileId },
  });
  if (!invoice) {
    return { ok: false, status: 404, error: "Invoice not found", code: "not_found" };
  }

  if (invoice.status === "paid") {
    await recordInvoicePaid(invoice.id);
    return { ok: true };
  }
  if (invoice.status === "cancelled") {
    return {
      ok: false,
      status: 400,
      error: "Cannot mark a cancelled invoice as paid",
      code: "unsupported",
    };
  }
  // The saved card is being charged for this visit right now: logging a
  // payment too would collect twice. The owner waits for the charge result.
  // Except when Village couldn't confirm the charge with Stripe (the run gave
  // up, or a day passed): the owner checks Stripe and records what they find.
  const autopayUnconfirmed = isAutopayChargeUnconfirmed(invoice);
  if (invoice.autopayStatus === "processing" && !autopayUnconfirmed) {
    return {
      ok: false,
      status: 409,
      error: "The saved card is being charged for this invoice. Check back in a minute.",
      code: "autopay_processing",
    };
  }
  if (invoice.status === "draft" && invoice.paidAt && args.allowPreparedReceipt) {
    await prisma.invoice.update({
      where: { id: invoice.id },
      data: {
        status: "paid",
        sentAt: invoice.sentAt ?? new Date(),
      },
    });
    await recordInvoicePaid(invoice.id);
    return { ok: true };
  }
  // A plan visit autopay is retrying (or couldn't confirm) is usually an
  // unsent draft: the owner can still log the payment, with no customer text.
  const autopayDraft =
    invoice.status === "draft" && (autopayUnconfirmed || isAutopayWaitingToRetry(invoice));
  const recordOnDraft = Boolean(args.recordOnDraft) || autopayDraft;
  if (invoice.status === "draft" && !recordOnDraft) {
    return {
      ok: false,
      status: 400,
      error: "Send the invoice before marking it paid",
      code: "unsupported",
    };
  }

  const parsed = parseProviderTipCents(args.tipCents, invoice.totalCents);
  if (!parsed.ok) {
    return { ok: false, status: 400, error: parsed.error, code: "invalid" };
  }

  let changedUnderUs = false;
  await prisma.$transaction(async (tx) => {
    // Guarded, so it never lands on an invoice the charge step claimed (or a
    // payment settled) after the read above: one collection per visit.
    const moved = await tx.invoice.updateMany({
      where: {
        id: invoice.id,
        status: { notIn: ["paid", "cancelled"] },
        paidAt: null,
        ...(autopayUnconfirmed
          ? {
              autopayStatus: "processing",
              stripePaymentIntentId: null,
              // Not after the owner's Charge card queued it again since the read.
              autopayLastDeclineCode: invoice.autopayLastDeclineCode,
            }
          : { autopayStatus: { not: "processing" } }),
      },
      data: {
        status: "paid",
        paidAt: new Date(),
        paymentSource: "other",
        tipCents: parsed.tipCents,
        ...(args.paymentMethod
          ? {
              notes: notesWithPaymentMethod(invoice.notes, args.paymentMethod),
              // The QuickBooks payment method.
              paymentMethod: args.paymentMethod,
            }
          : {}),
        stripeCheckoutSessionId: null,
        stripePaymentIntentId: null,
      },
    });
    if (moved.count !== 1) {
      changedUnderUs = true;
      return;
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

  if (changedUnderUs) {
    return {
      ok: false,
      status: 409,
      error: "This invoice changed while you were marking it paid. Check it and try again.",
      code: "changed",
    };
  }

  await recordInvoicePaid(invoice.id, undefined, {
    suppressCustomerMessage: recordOnDraft,
  });

  return { ok: true };
}
