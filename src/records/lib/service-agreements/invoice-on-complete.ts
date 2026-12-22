import { providerCanRequestReviews } from "@/records/lib/reviews/review-plan";
import { Prisma } from "@/records/db/client";
import { inngest } from "@/records/inngest/client";
import { signedCommsFetch } from "@/records/lib/comms/server";
import { prisma } from "@/records/lib/prisma";
import { captureException } from "@/records/lib/server/observability";
import {
  computeInvoiceTotals,
  formatInvoiceNumber,
  generateInvoiceToken,
} from "@/records/lib/validations/invoice";
import { resolveVisitPriceCents } from "@/records/lib/service-agreements/pricing";
import { priceInEffectOn } from "@/records/lib/service-agreements/renewals/price-history";
import { resolveAgreementCommunicationPlan } from "@/records/lib/service-agreements/types";
import { loadProviderReviewSettings } from "@/records/lib/reviews/review-destination";
import { isImportedRecord } from "@/records/lib/import/is-imported-record";
import {
  AUTOPAY_CHARGE_REQUESTED_EVENT,
  checkAutopayEligibility,
} from "@/records/lib/autopay/charge-eligibility";

export const AGREEMENT_INVOICE_SEND_RETRY_EVENT = "village/agreement-invoice.send-retry" as const;

export const MAX_AGREEMENT_INVOICE_SEND_RETRIES = 5;

export type InvoiceOnCompleteResult =
  | { status: "noop"; reason: string }
  | {
      status: "created";
      invoiceId: string;
      sent: boolean;
      /** The saved card will be charged instead of texting a pay link. */
      autopayScheduled?: true;
    }
  | { status: "idempotent"; invoiceId?: string };

function formatCustomerAddress(parts: {
  addressLine1: string | null;
  addressLine2: string | null;
  city: string | null;
  state: string | null;
  zip: string | null;
}): string | null {
  const line = [parts.addressLine1, parts.addressLine2].filter(Boolean).join(", ");
  const cityStateZip = [parts.city, parts.state, parts.zip].filter(Boolean).join(", ");
  const full = [line, cityStateZip].filter(Boolean).join(", ");
  return full.length > 0 ? full : null;
}

function isUniqueViolation(err: unknown): boolean {
  return err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002";
}

async function markSendFailure(invoiceId: string, errorMessage: string): Promise<number> {
  const updated = await prisma.invoice.update({
    where: { id: invoiceId },
    data: {
      sendFailedAt: new Date(),
      sendLastError: errorMessage.slice(0, 500),
      sendRetryCount: { increment: 1 },
    },
    select: { sendRetryCount: true },
  });
  return updated.sendRetryCount;
}

async function enqueueSendRetry(invoiceId: string): Promise<void> {
  await inngest.send({
    name: AGREEMENT_INVOICE_SEND_RETRY_EVENT,
    data: { invoiceId },
  });
}

/**
 * Attempt to send an agreement invoice via the messaging side. On failure, persist
 * send* failure fields and enqueue an Inngest retry (never drop the invoice).
 */
export async function sendAgreementInvoice(input: {
  invoiceId: string;
  providerProfileId: string;
  conversationId: string | null;
  smsBody?: string;
}): Promise<{ ok: boolean; error?: string }> {
  const { invoiceId, providerProfileId, conversationId } = input;
  try {
    const res = await signedCommsFetch(
      providerProfileId,
      `/api/inbox/invoices/${encodeURIComponent(invoiceId)}/send`,
      {
        method: "POST",
        body: JSON.stringify({
          conversationId,
          ...(input.smsBody ? { smsBody: input.smsBody } : {}),
        }),
      },
    );
    if (!res.ok) {
      const body = await res.text().catch(() => "");
      const message = body.slice(0, 400) || `comms send failed with status ${res.status}`;
      const retryCount = await markSendFailure(invoiceId, message);
      if (retryCount < MAX_AGREEMENT_INVOICE_SEND_RETRIES) {
        await enqueueSendRetry(invoiceId);
      }
      return { ok: false, error: message };
    }
    await prisma.invoice.update({
      where: { id: invoiceId },
      data: {
        sendFailedAt: null,
        sendLastError: null,
      },
    });
    return { ok: true };
  } catch (err) {
    const message = err instanceof Error ? err.message : "Unknown invoice send error";
    captureException(err, {
      context: "sendAgreementInvoice",
      invoiceId,
      providerProfileId,
    });
    const retryCount = await markSendFailure(invoiceId, message);
    if (retryCount < MAX_AGREEMENT_INVOICE_SEND_RETRIES) {
      await enqueueSendRetry(invoiceId);
    }
    return { ok: false, error: message };
  }
}

/**
 * Queues the first charge attempt. The event id dedupes a repeated send. If
 * Inngest can't take it, the invoice goes back to the pay-link flow rather
 * than sitting `scheduled` with no charge coming.
 */
async function requestAutopayCharge(invoiceId: string): Promise<boolean> {
  try {
    await inngest.send({
      id: `autopay-charge:${invoiceId}:1`,
      name: AUTOPAY_CHARGE_REQUESTED_EVENT,
      data: { invoiceId, attemptNumber: 1 },
    });
    return true;
  } catch (err) {
    captureException(err, { context: "invoiceOnBookingComplete:autopay", invoiceId });
    await prisma.invoice.updateMany({
      where: { id: invoiceId, autopayStatus: "scheduled" },
      data: { autopayStatus: "none" },
    });
    return false;
  }
}

/**
 * When a booking linked to a ServiceAgreement with invoicePolicy=on_complete
 * is marked Done, create a draft invoice (idempotent per agreement+booking)
 * and attempt delivery via the messaging side.
 */
export async function invoiceOnBookingComplete(
  bookingId: string,
): Promise<InvoiceOnCompleteResult> {
  const booking = await prisma.booking.findUnique({
    where: { id: bookingId },
    select: {
      id: true,
      status: true,
      scheduledAt: true,
      createdAt: true,
      source: true,
      importBatchId: true,
      serviceAgreementId: true,
      providerProfileId: true,
      providerServiceId: true,
      providerProfile: {
        select: { id: true, tier: true, planSource: true, stripeConnectId: true },
      },
      serviceAgreement: {
        select: {
          id: true,
          status: true,
          invoicePolicy: true,
          autopayEnabled: true,
          source: true,
          importBatchId: true,
          title: true,
          recurringPriceCents: true,
          prices: { select: { priceCents: true, effectiveFrom: true } },
          firstVisitPriceCents: true,
          conversationId: true,
          communicationPlan: true,
          customerId: true,
          addressLine1: true,
          addressLine2: true,
          city: true,
          state: true,
          zip: true,
          customer: {
            select: {
              id: true,
              name: true,
              email: true,
              phone: true,
              stripeCustomerId: true,
              addressLine1: true,
              city: true,
              state: true,
              zip: true,
            },
          },
        },
      },
    },
  });

  // Imported history visits never invoice or text anyone.
  if (isImportedRecord(booking)) {
    return { status: "noop", reason: "imported_record" };
  }

  if (!booking?.serviceAgreementId || !booking.serviceAgreement) {
    return { status: "noop", reason: "no_agreement" };
  }

  const agreement = booking.serviceAgreement;
  if (agreement.invoicePolicy !== "on_complete") {
    return { status: "noop", reason: "policy_not_on_complete" };
  }

  // Visit index = completed bookings on this agreement with scheduledAt <= this
  // one (includes the booking we just marked completed).
  const visitIndex = await prisma.booking.count({
    where: {
      serviceAgreementId: agreement.id,
      status: "completed",
      scheduledAt: { lte: booking.scheduledAt },
    },
  });

  const amountCents = resolveVisitPriceCents({
    visitIndex,
    // The price in effect on the visit's date, so a visit from last season is
    // billed at last season's price after a renewal raised it.
    recurringPriceCents: priceInEffectOn(booking.scheduledAt, agreement),
    firstVisitPriceCents: agreement.firstVisitPriceCents,
  });

  const lineName =
    agreement.title?.trim() || (visitIndex === 1 ? "First visit" : "Recurring visit");
  const lineItems = [
    {
      type: "service" as const,
      name: lineName,
      description: null as string | null,
      unitPriceCents: amountCents,
      quantity: 1,
      unitLabel: null as string | null,
      lineTotalCents: amountCents,
      sortOrder: 0,
      referenceId: booking.providerServiceId,
    },
  ];
  const totals = computeInvoiceTotals(lineItems);

  const customer = agreement.customer;
  const customerAddress =
    formatCustomerAddress({
      addressLine1: agreement.addressLine1,
      addressLine2: agreement.addressLine2,
      city: agreement.city,
      state: agreement.state,
      zip: agreement.zip,
    }) ??
    formatCustomerAddress({
      addressLine1: customer.addressLine1,
      addressLine2: null,
      city: customer.city,
      state: customer.state,
      zip: customer.zip,
    });

  const reviewSettings = await loadProviderReviewSettings(booking.providerProfileId);
  const askForReview =
    reviewSettings.askByDefault && (await providerCanRequestReviews(booking.providerProfileId));

  // Autopay: decided before the invoice exists so it is
  // created already `scheduled`; the pay link is never sent for it.
  const autopay =
    agreement.autopayEnabled && booking.providerProfile
      ? await checkAutopayEligibility({
          provider: booking.providerProfile,
          agreement,
          customer,
          invoiceTotalCents: totals.totalCents,
          invoicePreTaxCents: totals.subtotalCents,
        })
      : null;
  const autopayScheduled = autopay?.eligible === true;

  let invoiceId: string;
  try {
    invoiceId = await prisma.$transaction(async (tx) => {
      const updatedProvider = await tx.providerProfile.update({
        where: { id: booking.providerProfileId },
        data: {
          nextInvoiceNumber: { increment: 1 },
          invoicesUsedThisMonth: { increment: 1 },
        },
      });
      const invoiceNumber = formatInvoiceNumber(updatedProvider.nextInvoiceNumber - 1);
      const token = generateInvoiceToken();

      const created = await tx.invoice.create({
        data: {
          providerProfileId: booking.providerProfileId,
          customerId: agreement.customerId,
          customerName: customer.name,
          customerEmail: customer.email,
          customerPhone: customer.phone,
          customerAddress,
          invoiceNumber,
          status: "draft",
          subtotalCents: totals.subtotalCents,
          serviceFeeCents: totals.serviceFeeCents,
          totalCents: totals.totalCents,
          bookingId: booking.id,
          serviceAgreementId: agreement.id,
          token,
          // Counted above, so a later send doesn't count it again.
          usageCountedAt: new Date(),
          requestReviewOnPaid: askForReview,
          ...(autopayScheduled ? { autopayStatus: "scheduled" as const } : {}),
          lineItems: {
            create: lineItems.map((li) => ({
              type: li.type,
              name: li.name,
              description: li.description,
              unitPriceCents: li.unitPriceCents,
              quantity: li.quantity,
              unitLabel: li.unitLabel,
              lineTotalCents: li.lineTotalCents,
              sortOrder: li.sortOrder,
              referenceId: li.referenceId,
            })),
          },
        },
        select: { id: true },
      });
      return created.id;
    });
  } catch (err) {
    if (isUniqueViolation(err)) {
      // Already invoiced for this visit; treat as success (idempotent).
      return { status: "idempotent" };
    }
    captureException(err, {
      context: "invoiceOnBookingComplete:create",
      bookingId,
      serviceAgreementId: agreement.id,
    });
    throw err;
  }

  if (autopayScheduled && (await requestAutopayCharge(invoiceId))) {
    // One text for the homeowner: the receipt, sent once the charge goes
    // through and naming the card charged. No pay link alongside it.
    return { status: "created", invoiceId, sent: false, autopayScheduled: true };
  }

  const afterJob = resolveAgreementCommunicationPlan(agreement.communicationPlan).afterJob;
  const sendResult = afterJob.enabled
    ? await sendAgreementInvoice({
        invoiceId,
        providerProfileId: booking.providerProfileId,
        conversationId: agreement.conversationId,
        ...(afterJob.bodyOverride ? { smsBody: afterJob.bodyOverride } : {}),
      })
    : { ok: false };

  return {
    status: "created",
    invoiceId,
    sent: sendResult.ok,
  };
}
