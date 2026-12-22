import "server-only";

import { CommsNotConfiguredError, signedCommsFetch } from "@/records/lib/comms/server";
import { getSiteUrl } from "@/records/lib/site-url";

/**
 * QuickBooks failures the owner decides on, sent to the messaging side (POST
 * /api/inbox/quickbooks-events), signed like payment-events. Comms keeps one
 * open `quickbooks_sync` Needs You item per cause, so one item turned off in
 * QuickBooks holding five invoices is one item, not five. Comms writes the
 * owner-facing copy in the owner's language.
 *
 * - needs_owner: this invoice can't go until the owner acts on `causeKey`.
 * - resolved: this invoice went; comms drops it from its item and resolves
 *   the item once nothing is left on it.
 * - payout_needs_owner / payout_resolved: the same for a Stripe payout's
 *   deposit, grouped by cause and listing payouts instead.
 *
 * - resolved also goes when the invoice is cancelled in Village
 *   (cancelled-invoice.ts).
 *
 * Fail-soft: a comms outage never stops a sync run. The event that called
 * for the message is kept as unsent (quickbooks_sync_events.needs_you_unsent)
 * and the next pass, at the latest the hourly sweep's, sends it again
 * (comms is idempotent per invoice and cause).
 */

export type QuickBooksCause =
  /** Two or more QuickBooks customers could be this one. */
  | "customer_pick"
  /** QuickBooks didn't take the customer. */
  | "customer_failed"
  /** The customer is turned off in QuickBooks. */
  | "customer_off"
  /** The item a line uses is turned off in QuickBooks. */
  | "item_off"
  /** The invoice has no Village customer to send it to. */
  | "no_customer"
  /** QuickBooks turned the invoice down for another reason. */
  | "invoice_rejected"
  /** QuickBooks turned the payment down. */
  | "payment_rejected";

export type QuickBooksInvoiceRef = {
  id: string;
  number: string;
  customerName: string;
  /** Collected (total plus tip). */
  totalCents: number;
};

export type QuickBooksNeedsYouEvent =
  | {
      kind: "needs_owner";
      causeKey: string;
      cause: QuickBooksCause;
      /** The customer or item the cause is about, as the owner knows it. */
      name: string | null;
      /** Intuit's own words, for the generic causes. */
      detail: string | null;
      invoice: QuickBooksInvoiceRef;
      actionUrl: string;
    }
  | { kind: "resolved"; invoiceId: string }
  | {
      kind: "payout_needs_owner";
      causeKey: string;
      cause: QuickBooksPayoutCause;
      /** The account the cause is about, as QuickBooks names it. */
      name: string | null;
      detail: string | null;
      payout: QuickBooksPayoutRef;
      actionUrl: string;
    }
  | { kind: "payout_resolved"; payoutId: string };

/** Payout causes, one Needs You item each, listing the payouts it holds. */
export type QuickBooksPayoutCause =
  /** An instant or manual payout: Stripe doesn't itemize it, so the owner adds it. */
  | "payout_not_itemized"
  /** Card payments in a payout with no Village invoice in QuickBooks. */
  | "payout_to_check"
  /** A payout that didn't reach the bank: its deposit was taken back out. */
  | "payout_failed"
  /** No bank account picked for Stripe payouts. */
  | "deposit_account"
  /** An account the deposit posts to is turned off in QuickBooks. */
  | "account_off"
  /** QuickBooks turned the deposit (or journal entry, or refund receipt) down. */
  | "deposit_rejected";

export type QuickBooksPayoutRef = {
  id: string;
  /** The payout's arrival day, as Stripe gives it (its UTC date), "2026-11-25". */
  arrivalDate: string;
  /** What reached the bank (below zero when Stripe took money from it). */
  amountCents: number;
  /** Lines in it that went to Card payments to check (payout_to_check). */
  toCheckCount?: number;
};

/** The QuickBooks screen, where customer picks happen. */
export function quickBooksSettingsUrl(): string {
  return `${getSiteUrl().replace(/\/$/, "")}/settings/quickbooks`;
}

export async function mirrorQuickBooksEvent(
  providerProfileId: string,
  event: QuickBooksNeedsYouEvent,
): Promise<boolean> {
  try {
    const res = await signedCommsFetch(providerProfileId, "/api/inbox/quickbooks-events", {
      method: "POST",
      body: JSON.stringify(event),
    });
    if (!res.ok) {
      console.error("[quickbooks] comms mirror failed", res.status, event.kind);
      return false;
    }
    return true;
  } catch (error) {
    if (!(error instanceof CommsNotConfiguredError)) {
      console.error("[quickbooks] comms mirror failed", String(error).slice(0, 200));
    }
    return false;
  }
}
