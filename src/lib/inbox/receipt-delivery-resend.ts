import {
  sendInvoiceDocument,
  type SendDocumentResult,
} from "@/lib/inbox/send-document";
import { ReceiptDeliveryInProgressError } from "@/lib/inbox/receipt-delivery-idempotency";
import {
  channelViewFromDeliveryResult,
  deriveReceiptDeliveryOutcome,
  receiptResendTransitionId,
  type ReceiptDeliveryAttemptView,
  type ReceiptDeliveryOutcome,
} from "@/lib/inbox/receipt-delivery-status";
import { getReceiptDeliveryByTransition } from "@/lib/inbox/receipt-delivery-queries";

export class ReceiptResendInProgressError extends Error {
  constructor(public readonly paymentTransitionId: string) {
    super("Receipt resend is already processing");
    this.name = "ReceiptResendInProgressError";
  }
}

export type ReceiptResendResult = {
  invoiceId: string;
  paymentTransitionId: string;
  outcome: ReceiptDeliveryOutcome;
  duplicateAttempt: boolean;
  alreadySent: boolean;
  delivery: SendDocumentResult["delivery"];
  deliveries?: SendDocumentResult["deliveries"];
  attempt: ReceiptDeliveryAttemptView | null;
  token?: string;
  publicUrl?: string;
  totalCents?: number;
  status?: string;
  customerName?: string | null;
};

function outcomeFromSendDelivery(
  delivery: SendDocumentResult["delivery"],
): ReceiptDeliveryOutcome {
  return deriveReceiptDeliveryOutcome({
    status: "completed",
    smsStatus: delivery.sms.status,
    smsReason:
      "reason" in delivery.sms ? (delivery.sms.reason ?? null) : null,
    emailStatus: delivery.email.status,
    emailReason:
      "reason" in delivery.email ? (delivery.email.reason ?? null) : null,
  });
}

/**
 * Intentional customer receipt resend. `attemptId` is the idempotency key:
 * a new click must mint a new id; network retries reuse the same id.
 */
export async function resendInvoiceReceipt(opts: {
  tenantId: string;
  invoiceId: string;
  attemptId: string;
}): Promise<ReceiptResendResult> {
  const paymentTransitionId = receiptResendTransitionId(opts.attemptId);

  try {
    const result = await sendInvoiceDocument(
      opts.tenantId,
      opts.invoiceId,
      null,
      { receiptTransitionId: paymentTransitionId },
    );

    const attempt = await getReceiptDeliveryByTransition(
      opts.tenantId,
      opts.invoiceId,
      paymentTransitionId,
    );

    return {
      invoiceId: opts.invoiceId,
      paymentTransitionId,
      outcome: attempt?.outcome ?? outcomeFromSendDelivery(result.delivery),
      duplicateAttempt: result.alreadySent === true,
      alreadySent: result.alreadySent === true,
      delivery: result.delivery,
      ...(result.deliveries ? { deliveries: result.deliveries } : {}),
      attempt,
      token: result.token,
      publicUrl: result.publicUrl,
      totalCents: result.totalCents,
      status: result.status,
      customerName: result.customerName,
    };
  } catch (error) {
    if (error instanceof ReceiptDeliveryInProgressError) {
      throw new ReceiptResendInProgressError(paymentTransitionId);
    }
    throw error;
  }
}

/** Build a pending view when a duplicate in-flight claim is observed. */
export function pendingReceiptResendView(opts: {
  invoiceId: string;
  paymentTransitionId: string;
  attempt: ReceiptDeliveryAttemptView | null;
}): ReceiptResendResult {
  return {
    invoiceId: opts.invoiceId,
    paymentTransitionId: opts.paymentTransitionId,
    outcome: "pending",
    duplicateAttempt: true,
    alreadySent: false,
    delivery: {
      sms: { status: "skipped", reason: "receipt delivery is already processing" },
      email: {
        status: "skipped",
        reason: "receipt delivery is already processing",
      },
      smsThread: null,
    },
    attempt: opts.attempt,
  };
}

export function channelViewsFromDocumentDelivery(
  delivery: SendDocumentResult["delivery"],
) {
  return {
    sms: channelViewFromDeliveryResult(delivery.sms),
    email: channelViewFromDeliveryResult(delivery.email),
  };
}
