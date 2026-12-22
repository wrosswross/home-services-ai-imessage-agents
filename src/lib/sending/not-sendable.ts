// A quote or invoice that was withdrawn or voided after a send was queued
// (inside the one-minute hold, or from an old token) must not reach the
// customer. Thrown by the document senders and caught by the transport.

export const UNSENDABLE_STATUSES = new Set(["cancelled", "withdrawn"]);

export class DocumentNotSendableError extends Error {
  constructor(
    readonly kind: "quote" | "invoice",
    readonly status: string,
  ) {
    super(`This ${kind} is ${status}, so it can't be sent`);
    this.name = "DocumentNotSendableError";
  }
}

/**
 * A plan visit Village is charging to the homeowner's saved card (autopay
 * `scheduled` or `processing`). It is not a bill: the homeowner's one message
 * is the receipt once the charge goes through, so no send, no pay
 * link and no reminder. A visit waiting days to retry after a decline is the
 * exception: it is payable.
 */
export const AUTOPAY_PENDING_STATUSES = new Set(["scheduled", "processing"]);

export class AutopayChargePendingError extends Error {
  constructor() {
    super(
      "This visit is being charged to the card on file. The customer gets a receipt once it goes through, so there's nothing to send.",
    );
    this.name = "AutopayChargePendingError";
  }
}

/** The autopay columns of a public.invoices row, as the raw SQL selects them. */
export type AutopayRow = {
  status: string;
  paid_at: Date | string | null;
  autopay_status: string | null;
  autopay_attempt_count: number | null;
  autopay_next_attempt_at: Date | string | null;
  autopay_last_decline_code: string | null;
};

/**
 * A retry slot this close (or past) is about to be claimed, so the invoice
 * reads as being charged again. Matches Village's AUTOPAY_RETRY_PAYABLE_MARGIN_MS.
 */
const RETRY_PAYABLE_MARGIN_MS = 60 * 1000;

const isOpen = (row: AutopayRow) =>
  row.status !== "paid" && row.status !== "cancelled" && row.paid_at == null;

/**
 * Declined, and the next try waits days for its slot. The invoice is
 * payable meanwhile: sends, pay links and reminders go out. Same rule as
 * Village's isAutopayWaitingToRetry (village/src/lib/autopay/charge-pending.ts),
 * from existing columns: `scheduled`, a recorded decline, an attempt already
 * made, and a slot more than a minute away. Charge now and a card update set
 * the slot to now, so those read as being charged again at once.
 */
export function isAutopayWaitingToRetry(row: AutopayRow, now: Date = new Date()): boolean {
  if (!isOpen(row) || row.autopay_status !== "scheduled") return false;
  if (Number(row.autopay_attempt_count ?? 0) < 1 || !row.autopay_last_decline_code) return false;
  if (row.autopay_next_attempt_at == null) return false;
  const slot = new Date(row.autopay_next_attempt_at).getTime();
  return slot - now.getTime() > RETRY_PAYABLE_MARGIN_MS;
}

/** True while the saved card is about to be (or is being) charged for an unpaid invoice. */
export function isAutopayChargePending(row: AutopayRow, now: Date = new Date()): boolean {
  if (!isOpen(row)) return false;
  if (!AUTOPAY_PENDING_STATUSES.has(row.autopay_status ?? "")) return false;
  return !isAutopayWaitingToRetry(row, now);
}
