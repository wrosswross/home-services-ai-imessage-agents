import "server-only";

import { CommsNotConfiguredError, signedCommsFetch } from "@/records/lib/comms/server";

/**
 * Mirrors a payment event into the messaging side (POST /api/inbox/payment-events)
 * so it shows in the invoice's and customer's Activity, and Vinny sees it in
 * the briefing (comms' ConversationEvent spine). Needs You tasks are added
 * for the kinds that need the owner. Village keeps the payment state; this
 * is only the record of what happened, so it is fail-soft: a comms outage
 * never blocks a webhook or a homeowner's tap.
 */
export type PaymentEventKind =
  | "autopay_turned_off"
  | "autopay_charge_failed"
  | "autopay_failed"
  /** A charge Village couldn't confirm with Stripe; Needs You asks the owner to check. */
  | "autopay_unconfirmed"
  | "refunded"
  | "disputed";

export type PaymentEventInput = {
  kind: PaymentEventKind;
  /** Stable per event, so a replayed webhook mirrors once. */
  idempotencyKey: string;
  customerId: string;
  invoiceId?: string | null;
  serviceAgreementId?: string | null;
  /** Owner-facing one line ("Dana turned off automatic payments for Weekly mowing"). */
  summary: string;
  amountCents?: number | null;
};

export async function mirrorPaymentEvent(
  providerProfileId: string,
  event: PaymentEventInput,
): Promise<boolean> {
  try {
    const res = await signedCommsFetch(providerProfileId, "/api/inbox/payment-events", {
      method: "POST",
      body: JSON.stringify(event),
    });
    if (!res.ok) {
      console.error("[payment-events] comms mirror failed", res.status, event.kind);
      return false;
    }
    return true;
  } catch (error) {
    if (!(error instanceof CommsNotConfiguredError)) {
      console.error("[payment-events] comms mirror failed", error);
    }
    return false;
  }
}
