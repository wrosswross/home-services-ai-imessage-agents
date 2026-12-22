// An invoice whose visit is being charged to the saved card (autopay
// `scheduled` or `processing`) is not a bill for the homeowner: the one
// message they get is the receipt once the charge goes through.
// Every send, reminder and Pay surface reads this one rule.
//
// One exception: after a soft decline the next try waits up to
// days for its slot. That invoice is payable in the meantime (another card,
// a reminder, the owner's Charge now); only queued or in-progress charges
// block. It is derived from existing columns, no migration:
//   `scheduled` + a recorded decline + at least one attempt made + a slot
//   more than a minute away.
// Charge now, a card update and a stuck restart all set the slot to now, so
// those read as queued again at once.

import { autopayAttemptAt } from "./retry-schedule";

/** Owner-facing reason a send or reminder was refused. */
export const AUTOPAY_PENDING_SEND_MESSAGE =
  "This visit is being charged to the card on file. The customer gets a receipt once it goes through, so there's nothing to send.";

/** After this long with no charge started, a queued attempt counts as stuck. */
export const AUTOPAY_STUCK_AFTER_MS = 10 * 60 * 1000;

/**
 * A retry slot this close (or past) is about to be claimed: the invoice reads
 * as being charged again, and the pay link stops taking new Checkouts, so a
 * Checkout opened now can't race the claim that closes the old one.
 */
export const AUTOPAY_RETRY_PAYABLE_MARGIN_MS = 60 * 1000;

/** Stripe keeps idempotency keys for 24 hours; a claim older than this is unconfirmed. */
export const AUTOPAY_CLAIM_UNCONFIRMED_MS = 23 * 60 * 60 * 1000;

type DateLike = Date | string | null | undefined;

const toMs = (value: DateLike): number | null =>
  value == null ? null : (value instanceof Date ? value : new Date(value)).getTime();

export type AutopayPendingInput = {
  status: string;
  paidAt?: DateLike;
  autopayStatus?: string | null;
  autopayAttemptCount?: number | null;
  autopayNextAttemptAt?: DateLike;
  autopayLastDeclineCode?: string | null;
};

const isOpen = (invoice: { status: string; paidAt?: DateLike }) =>
  invoice.status !== "paid" && invoice.status !== "cancelled" && invoice.paidAt == null;

/**
 * An earlier attempt was declined and the next one waits for its slot
 * (3 or 7 days after the visit). The invoice is payable until then.
 */
export function isAutopayWaitingToRetry(
  invoice: AutopayPendingInput,
  now: Date = new Date(),
): boolean {
  if (!isOpen(invoice) || invoice.autopayStatus !== "scheduled") return false;
  if ((invoice.autopayAttemptCount ?? 0) < 1 || !invoice.autopayLastDeclineCode) return false;
  const slot = toMs(invoice.autopayNextAttemptAt);
  return slot != null && slot - now.getTime() > AUTOPAY_RETRY_PAYABLE_MARGIN_MS;
}

/** True while the saved card is about to be (or is being) charged for this invoice. */
export function isAutopayChargePending(
  invoice: AutopayPendingInput,
  now: Date = new Date(),
): boolean {
  if (!isOpen(invoice)) return false;
  if (invoice.autopayStatus !== "scheduled" && invoice.autopayStatus !== "processing") return false;
  return !isAutopayWaitingToRetry(invoice, now);
}

/**
 * When the declined attempt ran, for "Card declined {day}". No column keeps
 * it, so it is the earlier of the attempt's slot on the schedule (visit, +3
 * days) and the invoice's last write (the decline itself, unless something
 * was written since). An attempt run early (Charge now, a card update) is
 * before its slot, and the decline is the last write then.
 */
export function autopayDeclinedAt(invoice: {
  createdAt: Date;
  updatedAt: Date;
  autopayAttemptCount: number;
}): Date {
  const slot = autopayAttemptAt(invoice.createdAt, invoice.autopayAttemptCount);
  if (!slot) return invoice.updatedAt;
  return slot.getTime() <= invoice.updatedAt.getTime() ? slot : invoice.updatedAt;
}

// While `processing` no decline is pending, so `autopayLastDeclineCode`
// carries one of two Village markers (no migration). Every real outcome
// overwrites it: a decline writes Stripe's code, a success clears it.

/** The charge run gave up (Stripe unreachable) or its lookup failed: the owner decides. */
export const AUTOPAY_UNCONFIRMED_CODE = "village_unconfirmed";

const CONFIRMING_PREFIX = "village_confirming:";

/**
 * The owner's Charge card queued the unconfirmed attempt again, at `at`. The
 * time makes every tap's marker distinct, so a guarded update on it lets one
 * tap queue, and a run that never starts reads as unconfirmed again later.
 */
export function autopayConfirmingCode(at: Date): string {
  return `${CONFIRMING_PREFIX}${at.getTime()}`;
}

const confirmingSince = (code: string | null | undefined): number | null => {
  if (!code?.startsWith(CONFIRMING_PREFIX)) return null;
  const ms = Number(code.slice(CONFIRMING_PREFIX.length));
  return Number.isFinite(ms) ? ms : 0;
};

/**
 * Village claimed a charge but couldn't confirm with Stripe whether it went
 * through: `processing`, no PaymentIntent, and either the charge run gave up
 * (every retry failed, or its lookup failed), or the claim is a day or more
 * old. The owner may mark it paid after checking Stripe, or tap Charge card,
 * which asks Stripe first and charges only if it finds nothing.
 */
export function isAutopayChargeUnconfirmed(
  invoice: AutopayPendingInput & { stripePaymentIntentId?: string | null },
  now: Date = new Date(),
): boolean {
  if (!isOpen(invoice) || invoice.autopayStatus !== "processing") return false;
  if (invoice.stripePaymentIntentId) return false;
  const confirming = confirmingSince(invoice.autopayLastDeclineCode);
  // Charge card queued it again: being charged, unless that run never started.
  if (confirming != null) return now.getTime() - confirming >= AUTOPAY_STUCK_AFTER_MS;
  if (invoice.autopayLastDeclineCode === AUTOPAY_UNCONFIRMED_CODE) return true;
  // While `processing`, the slot column holds the claim time; null is an old claim.
  const claimedAt = toMs(invoice.autopayNextAttemptAt);
  return claimedAt == null || now.getTime() - claimedAt >= AUTOPAY_CLAIM_UNCONFIRMED_MS;
}

/** Owner-facing reason a void was refused while the card is being charged. */
export const AUTOPAY_CHARGING_VOID_MESSAGE =
  "The card on file is being charged for this visit right now. Wait for it to finish, then refund it if it shouldn't have been charged.";

/**
 * A void would not stop a charge already claimed and sent to Stripe: when it
 * goes through, the voided invoice is marked paid and the customer was charged
 * for a visit the owner thought was cancelled. So a void waits for the result.
 * An unconfirmed charge (the run gave up, or a day with nothing from Stripe)
 * can be voided after the owner checks Stripe, like it can be marked paid.
 */
export function isAutopayChargeInFlight(
  invoice: AutopayPendingInput & { stripePaymentIntentId?: string | null },
  now: Date = new Date(),
): boolean {
  if (!isOpen(invoice) || invoice.autopayStatus !== "processing") return false;
  return !isAutopayChargeUnconfirmed(invoice, now);
}

/**
 * A `scheduled` attempt that never started: no PaymentIntent and its slot
 * (the retry time, or the invoice's creation for the first try) passed more
 * than ten minutes ago. Seen when the charge event never
 * ran. The owner may queue it again; the claim step still lets only one run
 * charge, so a late original run can never charge twice.
 */
export function isAutopayAttemptStuck(
  invoice: {
    autopayStatus?: string | null;
    autopayNextAttemptAt?: Date | null;
    stripePaymentIntentId?: string | null;
    createdAt: Date;
  },
  now: Date = new Date(),
): boolean {
  if (invoice.autopayStatus !== "scheduled") return false;
  if (invoice.stripePaymentIntentId) return false;
  const slot = invoice.autopayNextAttemptAt ?? invoice.createdAt;
  return now.getTime() - slot.getTime() > AUTOPAY_STUCK_AFTER_MS;
}
