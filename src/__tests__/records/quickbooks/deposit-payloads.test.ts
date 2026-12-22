// @vitest-environment node

import { describe, expect, it } from "vitest";

import {
  bodyHash,
  depositBody,
  journalEntryBody,
  refundReceiptBody,
  type AccountIds,
} from "@/records/lib/quickbooks/deposit-payloads";
import type { DepositLine } from "@/records/lib/quickbooks/deposit-plan";

const ACCOUNTS: AccountIds = {
  stripe_fees: "201",
  village_fees: "202",
  refunds_clearing: "203",
  disputes: "204",
  card_payments_to_check: "205",
  stripe_balance_clearing: "206",
};

const ZONE = "America/New_York";

describe("deposit payloads", () => {
  it("links each payment and posts the fees as negative account lines", () => {
    const lines: DepositLine[] = [
      {
        kind: "payment",
        amountCents: 26_000,
        paymentQboId: "88",
        invoiceId: "i",
        description: "Invoice VLG-0050, Lisa Park",
      },
      { kind: "account", role: "stripe_fees", amountCents: -784, description: "Stripe fees" },
      { kind: "account", role: "village_fees", amountCents: -65, description: "Village fees" },
    ];
    expect(
      depositBody({
        stripePayoutId: "po_1",
        // Stripe's arrival_date for Nov 25: midnight UTC, which is still the
        // 24th in Atlanta. The deposit is dated the 25th, like the bank line.
        arrivalDate: new Date("2026-11-25T00:00:00Z"),
        bankAccountId: "35",
        lines,
        accounts: ACCOUNTS,
      }),
    ).toEqual({
      DepositToAccountRef: { value: "35" },
      TxnDate: "2026-11-25",
      PrivateNote: "Stripe payout po_1. Sent by Village.",
      Line: [
        {
          Amount: 260,
          Description: "Invoice VLG-0050, Lisa Park",
          LinkedTxn: [{ TxnId: "88", TxnType: "Payment", TxnLineId: "0" }],
        },
        {
          Amount: -7.84,
          Description: "Stripe fees",
          DetailType: "DepositLineDetail",
          DepositLineDetail: { AccountRef: { value: "201" } },
        },
        {
          Amount: -0.65,
          Description: "Village fees",
          DetailType: "DepositLineDetail",
          DepositLineDetail: { AccountRef: { value: "202" } },
        },
      ],
    });
  });

  it("makes a payout below $0 a journal entry whose debits equal its credits", () => {
    const body = journalEntryBody({
      stripePayoutId: "po_debit",
      arrivalDate: new Date("2026-11-30T00:00:00Z"),
      bankAccountId: "35",
      payoutCents: -2_500,
      lines: [
        {
          kind: "account",
          role: "card_payments_to_check",
          amountCents: 8_500,
          description: "Card payment",
        },
        {
          kind: "account",
          role: "disputes",
          amountCents: -9_500,
          description: "Disputed payment (dp_1)",
        },
        { kind: "account", role: "stripe_fees", amountCents: -1_500, description: "Stripe fees" },
      ],
      accounts: ACCOUNTS,
    });
    const lines = body.Line as {
      Amount: number;
      JournalEntryLineDetail: { PostingType: string; AccountRef: { value: string } };
    }[];
    expect(
      lines.map((l) => [
        l.JournalEntryLineDetail.PostingType,
        l.JournalEntryLineDetail.AccountRef.value,
        l.Amount,
      ]),
    ).toEqual([
      ["Credit", "35", 25],
      ["Credit", "205", 85],
      ["Debit", "204", 95],
      ["Debit", "201", 15],
    ]);
    const total = (type: string) =>
      lines
        .filter((l) => l.JournalEntryLineDetail.PostingType === type)
        .reduce((t, l) => t + l.Amount * 100, 0);
    expect(total("Debit")).toBe(total("Credit"));
    expect(body.TxnDate).toBe("2026-11-30");
  });

  it("refuses to build a journal entry for a payout above $0 or with a payment line", () => {
    const base = {
      stripePayoutId: "po_1",
      arrivalDate: new Date(),
      bankAccountId: "35",
      accounts: ACCOUNTS,
    };
    expect(() => journalEntryBody({ ...base, payoutCents: 100, lines: [] })).toThrow();
    expect(() =>
      journalEntryBody({
        ...base,
        payoutCents: -100,
        lines: [
          {
            kind: "payment",
            amountCents: 100,
            paymentQboId: "1",
            invoiceId: "i",
            description: "x",
          },
        ],
      }),
    ).toThrow();
  });

  it("refunds from Refunds clearing on the refund day, one non-taxable line", () => {
    expect(
      refundReceiptBody({
        refund: {
          lineId: "l1",
          invoiceId: "inv",
          customerQboId: "58",
          amountCents: 4_000,
          refundedOn: new Date("2026-11-24T18:00:00Z"),
          description: "Refund on invoice VLG-1061, Greg Lane",
        },
        refundItemId: "93",
        refundsClearingAccountId: "203",
        timeZone: ZONE,
        stripePayoutId: "po_2",
      }),
    ).toEqual({
      CustomerRef: { value: "58" },
      TxnDate: "2026-11-24",
      DepositToAccountRef: { value: "203" },
      PrivateNote:
        "Refund on invoice VLG-1061, Greg Lane. Card refund through Stripe, in payout po_2. Sent by Village.",
      Line: [
        {
          Amount: 40,
          Description: "Refund on invoice VLG-1061, Greg Lane",
          DetailType: "SalesItemLineDetail",
          SalesItemLineDetail: {
            ItemRef: { value: "93" },
            Qty: 1,
            UnitPrice: 40,
            TaxCodeRef: { value: "NON" },
          },
        },
      ],
    });
  });

  it("hashes the same body the same way whatever the key order", () => {
    expect(bodyHash({ a: 1, b: { c: 2, d: [1, 2] } })).toBe(
      bodyHash({ b: { d: [1, 2], c: 2 }, a: 1 }),
    );
    expect(bodyHash({ a: 1 })).not.toBe(bodyHash({ a: 2 }));
  });
});
