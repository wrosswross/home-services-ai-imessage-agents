/**
 * What one Stripe payout becomes in QuickBooks. Pure: the sync pass loads
 * the rows and this works out the lines, so
 * the tests pin every amount. Money is integer cents throughout.
 *
 * A payout above $0 is one Deposit into the bank account picked at connect:
 * - each card payment Village already sent is a line linked to its
 *   QuickBooks Payment, pulling it out of Undeposited Funds;
 * - a refund is a negative line to Refunds clearing (its refund receipt,
 *   dated the refund day, took the money out of Refunds clearing);
 * - a dispute is a negative line to Disputed payments, a won dispute a
 *   positive one; Stripe's dispute fee goes with Stripe fees;
 * - a charge with no Village invoice in QuickBooks (made in the Stripe
 *   dashboard, an older booking prepayment, or paid before the send-from
 *   date) goes to Card payments to check, and the owner gets a Needs You item;
 * - reserves and other Stripe balance moves go to Stripe balance clearing;
 * - Stripe's fees and Village's fees are one negative line each.
 * The lines add up to the payout, which is what reached the bank.
 *
 * A payout below $0 is a journal entry instead (QuickBooks takes no deposit
 * under $0): the bank is credited and every line posts the same way, with
 * card payments to Card payments to check (a journal entry can't move a
 * payment out of Undeposited Funds).
 *
 * The money from a failed earlier payout comes back to Stripe and rides in a
 * later one as a payout_failure line. If Village has that payout's lines and
 * it has no deposit standing in QuickBooks, its lines are placed again here,
 * so its payments still get deposited; otherwise the amount goes to Stripe
 * balance clearing for the owner to check.
 */

export type DepositAccountRole =
  | "stripe_fees"
  | "village_fees"
  | "refunds_clearing"
  | "disputes"
  | "card_payments_to_check"
  | "stripe_balance_clearing";

export const DEPOSIT_ACCOUNT_ROLES: readonly DepositAccountRole[] = [
  "stripe_fees",
  "village_fees",
  "refunds_clearing",
  "disputes",
  "card_payments_to_check",
  "stripe_balance_clearing",
];

/** One captured balance transaction (stripe_payout_lines). */
export type PlanLine = {
  id: string;
  type: string;
  reportingCategory: string;
  sourceId: string | null;
  invoiceId: string | null;
  bookingId: string | null;
  grossCents: number;
  stripeFeeCents: number;
  applicationFeeCents: number;
  netCents: number;
  availableOn: Date;
};

/** What the pass knows about an invoice a line paid or refunded. */
export type PlanInvoice = {
  id: string;
  invoiceNumber: string;
  customerName: string;
  /** Sent on or after the send-from date and not imported: it goes to QuickBooks. */
  inScope: boolean;
  /** Collected (total plus tip): what its QuickBooks Payment is for. */
  collectedCents: number;
  /** Its QuickBooks Payment, once the invoice sync sent it. */
  paymentQboId: string | null;
  /** Its customer in QuickBooks, for a refund receipt. */
  customerQboId: string | null;
};

/** An earlier payout whose money came back (payout_failure / payout_cancel). */
export type ReturnedPayout = {
  amountCents: number;
  /** Village has every line of it (reconciled). */
  reconciled: boolean;
  /** A deposit for it is still in QuickBooks. */
  depositStanding: boolean;
  lines: PlanLine[];
};

export type PlanInput = {
  payout: { id: string; stripePayoutId: string; amountCents: number };
  lines: PlanLine[];
  invoices: ReadonlyMap<string, PlanInvoice>;
  /** Refund receipts already in QuickBooks, by payout line id. */
  refundReceipts: ReadonlySet<string>;
  /** Earlier payouts by Stripe payout id (po_...). */
  returned: ReadonlyMap<string, ReturnedPayout>;
};

/** A line on the deposit (or journal entry). Positive adds to the bank side. */
export type DepositLine =
  | {
      kind: "payment";
      amountCents: number;
      paymentQboId: string;
      invoiceId: string;
      description: string;
    }
  | { kind: "account"; role: DepositAccountRole; amountCents: number; description: string };

/** A refund receipt to make before the deposit (from Refunds clearing). */
export type RefundToReceipt = {
  lineId: string;
  invoiceId: string;
  customerQboId: string;
  amountCents: number;
  refundedOn: Date;
  description: string;
};

/** A line nothing in Village explains; the owner gets one Needs You item per payout. */
export type LineToCheck = { lineId: string; amountCents: number; reason: CheckReason };

export type CheckReason =
  | "no_invoice"
  | "before_send_from"
  | "amount_differs"
  | "negative_payout"
  | "refund_failed"
  | "payout_returned"
  | "other_stripe_line";

export type DepositPlan =
  | {
      state: "ready";
      shape: "deposit" | "journal_entry";
      lines: DepositLine[];
      refunds: RefundToReceipt[];
      roles: DepositAccountRole[];
      toCheck: LineToCheck[];
    }
  /** A payment or customer isn't in QuickBooks yet: try again next pass. */
  | { state: "wait"; reason: "payment_not_sent" | "customer_not_sent"; invoiceId: string }
  /** The lines don't add up to the payout: never post a deposit that won't match the bank. */
  | { state: "totals"; linesCents: number; payoutCents: number };

const PAYMENT_TYPES = new Set(["charge", "payment"]);
const REFUND_TYPES = new Set(["refund", "payment_refund"]);
const REFUND_FAILURE_TYPES = new Set(["refund_failure", "payment_failure_refund"]);
const PAYOUT_RETURN_TYPES = new Set(["payout_failure", "payout_cancel"]);
const FEE_TYPES = new Set([
  "stripe_fee",
  "tax_fee",
  "stripe_fx_fee",
  "application_fee",
  "network_cost",
]);
const DISPUTE_CATEGORIES = new Set(["dispute", "dispute_reversal"]);
const BALANCE_TYPES = new Set([
  "reserve_transaction",
  "reserved_funds",
  "reserve_hold",
  "reserve_release",
]);

export type LineClass =
  | "payment"
  | "refund"
  | "refund_failure"
  | "dispute"
  | "payout_return"
  | "fee"
  | "balance"
  | "other";

/** Stripe's balance transaction type (and reporting category) to how it posts. */
export function classifyLine(line: Pick<PlanLine, "type" | "reportingCategory">): LineClass {
  if (PAYMENT_TYPES.has(line.type)) return "payment";
  if (REFUND_TYPES.has(line.type)) return "refund";
  if (REFUND_FAILURE_TYPES.has(line.type)) return "refund_failure";
  if (
    line.type === "dispute" ||
    (line.type === "adjustment" && DISPUTE_CATEGORIES.has(line.reportingCategory))
  ) {
    return "dispute";
  }
  if (PAYOUT_RETURN_TYPES.has(line.type)) return "payout_return";
  if (FEE_TYPES.has(line.type)) return "fee";
  if (BALANCE_TYPES.has(line.type)) return "balance";
  return "other";
}

const ref = (line: PlanLine): string => line.sourceId ?? line.id;

type Builder = {
  lines: DepositLine[];
  refunds: RefundToReceipt[];
  toCheck: LineToCheck[];
  stripeFees: number;
  villageFees: number;
};

type Placed = { ok: true } | Extract<DepositPlan, { state: "wait" }>;

const OK: Placed = { ok: true };

function toCheck(
  b: Builder,
  line: PlanLine,
  amountCents: number,
  reason: CheckReason,
  what: string,
) {
  if (amountCents === 0) return;
  b.lines.push({
    kind: "account",
    role: "card_payments_to_check",
    amountCents,
    description: `${what} (${ref(line)})`,
  });
  b.toCheck.push({ lineId: line.id, amountCents, reason });
}

function placePayment(b: Builder, input: PlanInput, line: PlanLine, journal: boolean): Placed {
  const invoice = line.invoiceId ? input.invoices.get(line.invoiceId) : undefined;
  if (!invoice) {
    toCheck(b, line, line.grossCents, "no_invoice", "Card payment with no Village invoice");
    return OK;
  }
  if (!invoice.inScope) {
    toCheck(
      b,
      line,
      line.grossCents,
      "before_send_from",
      `Card payment for invoice ${invoice.invoiceNumber}, not sent to QuickBooks`,
    );
    return OK;
  }
  if (!invoice.paymentQboId) {
    return { state: "wait", reason: "payment_not_sent", invoiceId: invoice.id };
  }
  if (invoice.collectedCents !== line.grossCents || journal) {
    // The QuickBooks Payment is for a different amount (or a journal entry
    // can't take it out of Undeposited Funds): park the charge for the owner.
    toCheck(
      b,
      line,
      line.grossCents,
      journal ? "negative_payout" : "amount_differs",
      `Card payment for invoice ${invoice.invoiceNumber}`,
    );
    return OK;
  }
  b.lines.push({
    kind: "payment",
    amountCents: line.grossCents,
    paymentQboId: invoice.paymentQboId,
    invoiceId: invoice.id,
    description: `Invoice ${invoice.invoiceNumber}, ${invoice.customerName}`.slice(0, 4000),
  });
  return OK;
}

function placeRefund(b: Builder, input: PlanInput, line: PlanLine): Placed {
  const invoice = line.invoiceId ? input.invoices.get(line.invoiceId) : undefined;
  if (!invoice || !invoice.inScope) {
    // The charge it reverses was never in QuickBooks as a Village payment.
    toCheck(b, line, line.grossCents, invoice ? "before_send_from" : "no_invoice", "Refund");
    return OK;
  }
  if (!invoice.customerQboId) {
    return { state: "wait", reason: "customer_not_sent", invoiceId: invoice.id };
  }
  const description = `Refund on invoice ${invoice.invoiceNumber}, ${invoice.customerName}`;
  if (!input.refundReceipts.has(line.id)) {
    b.refunds.push({
      lineId: line.id,
      invoiceId: invoice.id,
      customerQboId: invoice.customerQboId,
      amountCents: Math.abs(line.grossCents),
      refundedOn: line.availableOn,
      description,
    });
  }
  b.lines.push({
    kind: "account",
    role: "refunds_clearing",
    amountCents: line.grossCents,
    description,
  });
  return OK;
}

function placeLine(
  b: Builder,
  input: PlanInput,
  line: PlanLine,
  journal: boolean,
  depth: number,
): Placed {
  b.stripeFees += line.stripeFeeCents;
  b.villageFees += line.applicationFeeCents;
  switch (classifyLine(line)) {
    case "payment":
      return placePayment(b, input, line, journal);
    case "refund":
      return placeRefund(b, input, line);
    case "refund_failure":
      toCheck(b, line, line.grossCents, "refund_failed", "Refund that failed and came back");
      return OK;
    case "dispute":
      if (line.grossCents !== 0) {
        b.lines.push({
          kind: "account",
          role: "disputes",
          amountCents: line.grossCents,
          description: `${line.grossCents < 0 ? "Disputed payment" : "Dispute won"} (${ref(line)})`,
        });
      }
      return OK;
    case "fee":
      // A fee Stripe takes as its own transaction: the whole amount is the fee.
      b.stripeFees -= line.grossCents;
      return OK;
    case "balance":
      if (line.grossCents !== 0) {
        b.lines.push({
          kind: "account",
          role: "stripe_balance_clearing",
          amountCents: line.grossCents,
          description: `Stripe ${line.type.replace(/_/g, " ")} (${ref(line)})`,
        });
      }
      return OK;
    case "payout_return":
      return placeReturn(b, input, line, journal, depth);
    case "other":
      if (line.grossCents !== 0) {
        b.lines.push({
          kind: "account",
          role: "stripe_balance_clearing",
          amountCents: line.grossCents,
          description: `Stripe ${line.type.replace(/_/g, " ")} (${ref(line)})`,
        });
        b.toCheck.push({
          lineId: line.id,
          amountCents: line.grossCents,
          reason: "other_stripe_line",
        });
      }
      return OK;
  }
}

function placeReturn(
  b: Builder,
  input: PlanInput,
  line: PlanLine,
  journal: boolean,
  depth: number,
): Placed {
  const earlier = line.sourceId ? input.returned.get(line.sourceId) : undefined;
  const sum = earlier?.lines.reduce((total, row) => total + row.netCents, 0);
  const usable =
    depth === 0 &&
    earlier &&
    earlier.reconciled &&
    !earlier.depositStanding &&
    earlier.lines.length > 0 &&
    sum === line.netCents;
  if (!usable) {
    if (line.grossCents !== 0) {
      b.lines.push({
        kind: "account",
        role: "stripe_balance_clearing",
        amountCents: line.grossCents,
        description: `Returned Stripe payout (${ref(line)})`,
      });
      b.toCheck.push({ lineId: line.id, amountCents: line.grossCents, reason: "payout_returned" });
    }
    return OK;
  }
  for (const row of earlier.lines) {
    const placed = placeLine(b, input, row, journal, depth + 1);
    if (!("ok" in placed)) return placed;
  }
  return OK;
}

/** The payout as QuickBooks lines, or why it has to wait. */
export function planDeposit(input: PlanInput): DepositPlan {
  const journal = input.payout.amountCents < 0;
  const b: Builder = { lines: [], refunds: [], toCheck: [], stripeFees: 0, villageFees: 0 };
  for (const line of input.lines) {
    const placed = placeLine(b, input, line, journal, 0);
    if (!("ok" in placed)) return placed;
  }
  if (b.stripeFees !== 0) {
    b.lines.push({
      kind: "account",
      role: "stripe_fees",
      amountCents: -b.stripeFees,
      description: "Stripe fees",
    });
  }
  if (b.villageFees !== 0) {
    b.lines.push({
      kind: "account",
      role: "village_fees",
      amountCents: -b.villageFees,
      description: "Village fees",
    });
  }
  const linesCents = b.lines.reduce((total, row) => total + row.amountCents, 0);
  if (linesCents !== input.payout.amountCents || input.payout.amountCents === 0) {
    return { state: "totals", linesCents, payoutCents: input.payout.amountCents };
  }
  const roles = new Set<DepositAccountRole>();
  for (const row of b.lines) if (row.kind === "account") roles.add(row.role);
  return {
    state: "ready",
    shape: journal ? "journal_entry" : "deposit",
    lines: b.lines,
    refunds: b.refunds,
    roles: DEPOSIT_ACCOUNT_ROLES.filter((role) => roles.has(role)),
    toCheck: b.toCheck,
  };
}
