// @vitest-environment node

import { describe, expect, it } from "vitest";

import {
  classifyLine,
  planDeposit,
  type PlanInput,
  type PlanInvoice,
  type PlanLine,
} from "@/records/lib/quickbooks/deposit-plan";

/**
 * Two worked deposits and every
 * odd case the payout capture records: a refund in a later payout, a dispute and its
 * reversal, a charge with no invoice, a payout below $0, a payout that came
 * back. Fees are 2.9% + 30c (Stripe) and 25 bps (Village), rounded per charge.
 */

let n = 0;
const line = (over: Partial<PlanLine>): PlanLine => {
  n += 1;
  return {
    id: `line-${n}`,
    type: "charge",
    reportingCategory: "charge",
    sourceId: `ch_${n}`,
    invoiceId: null,
    bookingId: null,
    grossCents: 0,
    stripeFeeCents: 0,
    applicationFeeCents: 0,
    netCents: 0,
    availableOn: new Date("2026-11-25T00:00:00Z"),
    ...over,
  };
};

const charge = (invoiceId: string | null, gross: number, stripe: number, village: number) =>
  line({
    invoiceId,
    grossCents: gross,
    stripeFeeCents: stripe,
    applicationFeeCents: village,
    netCents: gross - stripe - village,
  });

const invoice = (id: string, cents: number, over: Partial<PlanInvoice> = {}): PlanInvoice => ({
  id,
  invoiceNumber: `VLG-${id}`,
  customerName: `Customer ${id}`,
  inScope: true,
  collectedCents: cents,
  paymentQboId: `pay-${id}`,
  customerQboId: `cust-${id}`,
  ...over,
});

const input = (
  amountCents: number,
  lines: PlanLine[],
  invoices: PlanInvoice[],
  over: Partial<PlanInput> = {},
): PlanInput => ({
  payout: { id: "payout-1", stripePayoutId: "po_1", amountCents },
  lines,
  invoices: new Map(invoices.map((row) => [row.id, row])),
  refundReceipts: new Set(),
  returned: new Map(),
  ...over,
});

const sum = (rows: { amountCents: number }[]) => rows.reduce((t, r) => t + r.amountCents, 0);

describe("planDeposit", () => {
  it("deposit 1 (Wed Nov 25): five payments less Stripe and Village fees is $1,005.73", () => {
    const plan = planDeposit(
      input(
        100_573,
        [
          charge("dana", 8_500, 277, 21),
          charge("priya", 9_500, 306, 24),
          charge("omar", 42_000, 1_248, 105),
          charge("lisa", 26_000, 784, 65),
          charge("nate", 18_000, 552, 45),
        ],
        [
          invoice("dana", 8_500),
          invoice("priya", 9_500),
          invoice("omar", 42_000),
          invoice("lisa", 26_000),
          invoice("nate", 18_000),
        ],
      ),
    );
    expect(plan.state).toBe("ready");
    if (plan.state !== "ready") return;
    expect(plan.shape).toBe("deposit");
    expect(plan.lines.filter((l) => l.kind === "payment")).toHaveLength(5);
    expect(plan.lines.find((l) => l.kind === "payment")).toMatchObject({
      amountCents: 8_500,
      paymentQboId: "pay-dana",
      invoiceId: "dana",
    });
    expect(plan.lines.at(-2)).toEqual({
      kind: "account",
      role: "stripe_fees",
      amountCents: -3_167,
      description: "Stripe fees",
    });
    expect(plan.lines.at(-1)).toEqual({
      kind: "account",
      role: "village_fees",
      amountCents: -260,
      description: "Village fees",
    });
    expect(sum(plan.lines)).toBe(100_573);
    expect(plan.roles).toEqual(["stripe_fees", "village_fees"]);
    expect(plan.refunds).toEqual([]);
    expect(plan.toCheck).toEqual([]);
  });

  it("deposit 2 (Fri Nov 27): Greg Lane's $40 refund is a refund receipt and a negative line", () => {
    const refund = line({
      type: "refund",
      reportingCategory: "refund",
      sourceId: "re_greg",
      invoiceId: "greg",
      grossCents: -4_000,
      netCents: -4_000,
      availableOn: new Date("2026-11-24T18:00:00Z"),
    });
    const plan = planDeposit(
      input(
        46_755,
        [
          charge("sam", 13_000, 407, 33),
          charge("maya", 31_000, 929, 78),
          charge("tom", 8_500, 277, 21),
          refund,
        ],
        [
          invoice("sam", 13_000),
          invoice("maya", 31_000),
          invoice("tom", 8_500),
          invoice("greg", 16_000, { invoiceNumber: "VLG-1061", customerName: "Greg Lane" }),
        ],
      ),
    );
    expect(plan.state).toBe("ready");
    if (plan.state !== "ready") return;
    expect(sum(plan.lines)).toBe(46_755);
    expect(plan.lines).toContainEqual({
      kind: "account",
      role: "refunds_clearing",
      amountCents: -4_000,
      description: "Refund on invoice VLG-1061, Greg Lane",
    });
    expect(plan.refunds).toEqual([
      {
        lineId: refund.id,
        invoiceId: "greg",
        customerQboId: "cust-greg",
        amountCents: 4_000,
        refundedOn: new Date("2026-11-24T18:00:00Z"),
        description: "Refund on invoice VLG-1061, Greg Lane",
      },
    ]);
    expect(plan.roles).toEqual(["stripe_fees", "village_fees", "refunds_clearing"]);
  });

  it("doesn't make a refund receipt twice", () => {
    const refund = line({
      type: "refund",
      invoiceId: "greg",
      grossCents: -4_000,
      netCents: -4_000,
    });
    const plan = planDeposit(
      input(
        4_663,
        [charge("sam", 8_663, 0, 0), refund],
        [invoice("sam", 8_663), invoice("greg", 4_000)],
        {
          refundReceipts: new Set([refund.id]),
        },
      ),
    );
    expect(plan.state === "ready" && plan.refunds).toEqual([]);
  });

  it("waits while a payment isn't in QuickBooks yet", () => {
    const plan = planDeposit(
      input(
        8_202,
        [charge("dana", 8_500, 277, 21)],
        [invoice("dana", 8_500, { paymentQboId: null })],
      ),
    );
    expect(plan).toEqual({ state: "wait", reason: "payment_not_sent", invoiceId: "dana" });
  });

  it("waits for the customer before a refund receipt", () => {
    const refund = line({
      type: "refund",
      invoiceId: "greg",
      grossCents: -4_000,
      netCents: -4_000,
    });
    const plan = planDeposit(
      input(
        4_500,
        [charge("sam", 8_500, 0, 0), refund],
        [invoice("sam", 8_500), invoice("greg", 4_000, { customerQboId: null })],
      ),
    );
    expect(plan).toEqual({ state: "wait", reason: "customer_not_sent", invoiceId: "greg" });
  });

  it("puts a charge with no Village invoice in Card payments to check", () => {
    const stray = charge(null, 5_000, 175, 0);
    const plan = planDeposit(
      input(13_027, [charge("dana", 8_500, 277, 21), stray], [invoice("dana", 8_500)]),
    );
    expect(plan.state).toBe("ready");
    if (plan.state !== "ready") return;
    expect(sum(plan.lines)).toBe(13_027);
    expect(plan.lines).toContainEqual({
      kind: "account",
      role: "card_payments_to_check",
      amountCents: 5_000,
      description: `Card payment with no Village invoice (${stray.sourceId})`,
    });
    expect(plan.toCheck).toEqual([{ lineId: stray.id, amountCents: 5_000, reason: "no_invoice" }]);
  });

  it("puts a charge for an invoice from before the send-from date in Card payments to check", () => {
    const old = charge("oct", 6_500, 219, 16);
    const plan = planDeposit(
      input(6_265, [old], [invoice("oct", 6_500, { inScope: false, paymentQboId: null })]),
    );
    expect(plan.state === "ready" && plan.toCheck).toEqual([
      { lineId: old.id, amountCents: 6_500, reason: "before_send_from" },
    ]);
  });

  it("makes no refund receipt for an invoice from before the send-from date", () => {
    const refund = line({ type: "refund", invoiceId: "oct", grossCents: -2_000, netCents: -2_000 });
    const plan = planDeposit(
      input(
        6_500,
        [charge("dana", 8_500, 0, 0), refund],
        [invoice("dana", 8_500), invoice("oct", 6_500, { inScope: false, paymentQboId: null })],
      ),
    );
    expect(plan.state).toBe("ready");
    if (plan.state !== "ready") return;
    expect(plan.refunds).toEqual([]);
    expect(plan.lines).toContainEqual(
      expect.objectContaining({ role: "card_payments_to_check", amountCents: -2_000 }),
    );
    expect(plan.toCheck).toEqual([
      { lineId: refund.id, amountCents: -2_000, reason: "before_send_from" },
    ]);
  });

  it("never links a payment whose QuickBooks amount differs from the charge", () => {
    const plan = planDeposit(
      input(8_202, [charge("dana", 8_500, 277, 21)], [invoice("dana", 9_000)]),
    );
    expect(plan.state === "ready" && plan.toCheck[0]!.reason).toBe("amount_differs");
    expect(plan.state === "ready" && plan.lines.some((l) => l.kind === "payment")).toBe(false);
  });

  it("posts a lost dispute and its fee, and a won dispute back", () => {
    const lost = line({
      type: "adjustment",
      reportingCategory: "dispute",
      sourceId: "dp_1",
      grossCents: -9_500,
      stripeFeeCents: 1_500,
      netCents: -11_000,
    });
    const won = line({
      type: "adjustment",
      reportingCategory: "dispute_reversal",
      sourceId: "dp_2",
      grossCents: 6_500,
      netCents: 6_500,
    });
    const plan = planDeposit(
      input(25_500, [charge("omar", 30_000, 0, 0), lost, won], [invoice("omar", 30_000)]),
    );
    expect(plan.state).toBe("ready");
    if (plan.state !== "ready") return;
    expect(plan.lines).toContainEqual({
      kind: "account",
      role: "disputes",
      amountCents: -9_500,
      description: "Disputed payment (dp_1)",
    });
    expect(plan.lines).toContainEqual({
      kind: "account",
      role: "disputes",
      amountCents: 6_500,
      description: "Dispute won (dp_2)",
    });
    expect(plan.lines).toContainEqual({
      kind: "account",
      role: "stripe_fees",
      amountCents: -1_500,
      description: "Stripe fees",
    });
    expect(sum(plan.lines)).toBe(25_500);
  });

  it("makes a payout below $0 a journal entry, with no payment lines", () => {
    const lost = line({
      type: "adjustment",
      reportingCategory: "dispute",
      grossCents: -9_500,
      stripeFeeCents: 1_500,
      netCents: -11_000,
    });
    const plan = planDeposit(
      input(-2_500, [charge("dana", 8_500, 0, 0), lost], [invoice("dana", 8_500)]),
    );
    expect(plan.state).toBe("ready");
    if (plan.state !== "ready") return;
    expect(plan.shape).toBe("journal_entry");
    expect(plan.lines.some((l) => l.kind === "payment")).toBe(false);
    expect(plan.toCheck.map((row) => row.reason)).toEqual(["negative_payout"]);
    expect(sum(plan.lines)).toBe(-2_500);
  });

  it("deposits a failed payout's payments again when its money comes back", () => {
    const earlier = [charge("dana", 8_500, 277, 21), charge("priya", 9_500, 306, 24)];
    const back = line({
      type: "payout_failure",
      reportingCategory: "payout_reversal",
      sourceId: "po_failed",
      grossCents: 17_372,
      netCents: 17_372,
    });
    const plan = planDeposit(
      input(
        25_574,
        [charge("nate", 8_500, 277, 21), back],
        [invoice("dana", 8_500), invoice("priya", 9_500), invoice("nate", 8_500)],
        {
          returned: new Map([
            [
              "po_failed",
              { amountCents: 17_372, reconciled: true, depositStanding: false, lines: earlier },
            ],
          ]),
        },
      ),
    );
    expect(plan.state).toBe("ready");
    if (plan.state !== "ready") return;
    expect(
      plan.lines
        .filter((l) => l.kind === "payment")
        .map((l) => l.kind === "payment" && l.invoiceId),
    ).toEqual(["nate", "dana", "priya"]);
    expect(sum(plan.lines)).toBe(25_574);
    expect(plan.toCheck).toEqual([]);
  });

  it("parks returned money in Stripe balance clearing when Village can't explain it", () => {
    const back = line({
      type: "payout_failure",
      sourceId: "po_unknown",
      grossCents: 5_000,
      netCents: 5_000,
    });
    const plan = planDeposit(input(5_000, [back], []));
    expect(plan.state === "ready" && plan.lines).toEqual([
      {
        kind: "account",
        role: "stripe_balance_clearing",
        amountCents: 5_000,
        description: "Returned Stripe payout (po_unknown)",
      },
    ]);
    expect(plan.state === "ready" && plan.toCheck[0]!.reason).toBe("payout_returned");
  });

  it("folds Stripe's own fee transactions into Stripe fees and reserves into Stripe balance clearing", () => {
    const fee = line({
      type: "stripe_fee",
      reportingCategory: "fee",
      grossCents: -200,
      netCents: -200,
    });
    const hold = line({
      type: "reserve_hold",
      reportingCategory: "risk_reserved_funds",
      grossCents: -1_000,
      netCents: -1_000,
    });
    const plan = planDeposit(
      input(7_300, [charge("dana", 8_500, 0, 0), fee, hold], [invoice("dana", 8_500)]),
    );
    expect(plan.state).toBe("ready");
    if (plan.state !== "ready") return;
    expect(plan.lines).toContainEqual({
      kind: "account",
      role: "stripe_fees",
      amountCents: -200,
      description: "Stripe fees",
    });
    expect(plan.lines).toContainEqual(
      expect.objectContaining({ role: "stripe_balance_clearing", amountCents: -1_000 }),
    );
    expect(plan.toCheck).toEqual([]);
  });

  it("never posts a deposit that doesn't add up to the payout", () => {
    const plan = planDeposit(
      input(9_999, [charge("dana", 8_500, 277, 21)], [invoice("dana", 8_500)]),
    );
    expect(plan).toEqual({ state: "totals", linesCents: 8_202, payoutCents: 9_999 });
  });
});

describe("classifyLine", () => {
  it.each([
    ["charge", "charge", "payment"],
    ["payment", "charge", "payment"],
    ["refund", "refund", "refund"],
    ["payment_refund", "refund", "refund"],
    ["refund_failure", "refund_failure", "refund_failure"],
    ["adjustment", "dispute", "dispute"],
    ["adjustment", "dispute_reversal", "dispute"],
    ["adjustment", "other_adjustment", "other"],
    ["payout_failure", "payout_reversal", "payout_return"],
    ["stripe_fee", "fee", "fee"],
    ["reserve_release", "risk_reserved_funds", "balance"],
    ["transfer", "transfer", "other"],
  ] as const)("%s / %s is %s", (type, reportingCategory, expected) => {
    expect(classifyLine({ type, reportingCategory })).toBe(expected);
  });
});
