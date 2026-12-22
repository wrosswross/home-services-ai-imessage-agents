import { createHash } from "node:crypto";

import type {
  DepositAccountRole,
  DepositLine,
  RefundToReceipt,
} from "@/records/lib/quickbooks/deposit-plan";
import { localDate } from "@/records/lib/quickbooks/invoice-payloads";

/**
 * What Village sends for a payout. Pure, so the tests pin every
 * shape Intuit gets (Accounting API v3, minorversion 75).
 *
 * Deposit: DepositToAccountRef (the bank picked at connect), TxnDate (the
 * payout's arrival day, see payoutArrivalDay), PrivateNote with the Stripe
 * payout id, and Lines. A payment line is `{ Amount, LinkedTxn: [{ TxnId,
 * TxnType: "Payment", TxnLineId: "0" }] }`, which takes that payment out of
 * Undeposited Funds. Every other line is `{ Amount, DetailType:
 * "DepositLineDetail", DepositLineDetail: { AccountRef } }`; fees, refunds
 * and lost disputes are negative. Intuit totals the lines, and they add up
 * to the payout.
 *
 * JournalEntry (payout below $0): one Credit line to the bank for what left
 * it, and each other line as a Debit (negative) or Credit (positive) to its
 * account, so debits equal credits.
 *
 * RefundReceipt: CustomerRef, TxnDate (the refund day), DepositToAccountRef
 * Refunds clearing (the money leaves from there; the payout's negative line
 * puts it back), and one non-taxable line to the Refunds item.
 */

type Body = Record<string, unknown>;

export type AccountIds = Record<DepositAccountRole, string>;

export const DELETED_HASH = "deleted";

const dollars = (cents: number): number => Math.round(cents) / 100;

const NON_TAXABLE = { value: "NON" } as const;

const clip = (text: string, max: number) => text.slice(0, max);

/**
 * The day a payout reaches the bank. Stripe's arrival_date is a calendar day
 * sent as midnight UTC, not a moment in the business's day: read in a US zone
 * it would fall on the evening before, a day off the bank line.
 */
export function payoutArrivalDay(arrivalDate: Date): string {
  return arrivalDate.toISOString().slice(0, 10);
}

const note = (stripePayoutId: string, extra?: string) =>
  clip(`Stripe payout ${stripePayoutId}${extra ? `, ${extra}` : ""}. Sent by Village.`, 4000);

export function depositBody(input: {
  stripePayoutId: string;
  arrivalDate: Date;
  bankAccountId: string;
  lines: readonly DepositLine[];
  accounts: AccountIds;
}): Body {
  return {
    DepositToAccountRef: { value: input.bankAccountId },
    TxnDate: payoutArrivalDay(input.arrivalDate),
    PrivateNote: note(input.stripePayoutId),
    Line: input.lines.map((line) =>
      line.kind === "payment"
        ? {
            Amount: dollars(line.amountCents),
            Description: clip(line.description, 4000),
            LinkedTxn: [{ TxnId: line.paymentQboId, TxnType: "Payment", TxnLineId: "0" }],
          }
        : {
            Amount: dollars(line.amountCents),
            Description: clip(line.description, 4000),
            DetailType: "DepositLineDetail",
            DepositLineDetail: { AccountRef: { value: input.accounts[line.role] } },
          },
    ),
  };
}

const journalLine = (accountId: string, amountCents: number, description: string): Body => ({
  Amount: dollars(Math.abs(amountCents)),
  Description: clip(description, 4000),
  DetailType: "JournalEntryLineDetail",
  JournalEntryLineDetail: {
    PostingType: amountCents < 0 ? "Debit" : "Credit",
    AccountRef: { value: accountId },
  },
});

/** A payout below $0. Payment lines never reach here (the plan parks them). */
export function journalEntryBody(input: {
  stripePayoutId: string;
  arrivalDate: Date;
  bankAccountId: string;
  payoutCents: number;
  lines: readonly DepositLine[];
  accounts: AccountIds;
}): Body {
  if (input.payoutCents >= 0) throw new Error("A journal entry is only for a payout below $0");
  const lines = input.lines.map((line) => {
    if (line.kind === "payment") throw new Error("A journal entry can't take a payment line");
    return journalLine(input.accounts[line.role], line.amountCents, line.description);
  });
  return {
    TxnDate: payoutArrivalDay(input.arrivalDate),
    PrivateNote: note(input.stripePayoutId, "taken from the bank"),
    Line: [
      {
        Amount: dollars(-input.payoutCents),
        Description: clip(`Stripe payout ${input.stripePayoutId}`, 4000),
        DetailType: "JournalEntryLineDetail",
        JournalEntryLineDetail: {
          PostingType: "Credit",
          AccountRef: { value: input.bankAccountId },
        },
      },
      ...lines,
    ],
  };
}

export function refundReceiptBody(input: {
  refund: RefundToReceipt;
  refundItemId: string;
  refundsClearingAccountId: string;
  timeZone: string;
  stripePayoutId: string;
}): Body {
  const amount = dollars(input.refund.amountCents);
  return {
    CustomerRef: { value: input.refund.customerQboId },
    TxnDate: localDate(input.refund.refundedOn, input.timeZone),
    DepositToAccountRef: { value: input.refundsClearingAccountId },
    PrivateNote: clip(
      `${input.refund.description}. Card refund through Stripe, in payout ${input.stripePayoutId}. Sent by Village.`,
      4000,
    ),
    Line: [
      {
        Amount: amount,
        Description: clip(input.refund.description, 4000),
        DetailType: "SalesItemLineDetail",
        SalesItemLineDetail: {
          ItemRef: { value: input.refundItemId },
          Qty: 1,
          UnitPrice: amount,
          TaxCodeRef: NON_TAXABLE,
        },
      },
    ],
  };
}

/** Stable over key order, so the link's hash means "this exact body". */
export function bodyHash(body: Body): string {
  const canonical = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(canonical);
    if (value && typeof value === "object") {
      return Object.fromEntries(
        Object.keys(value as Body)
          .sort()
          .map((key) => [key, canonical((value as Body)[key])]),
      );
    }
    return value;
  };
  return createHash("sha256")
    .update(JSON.stringify(canonical(body)))
    .digest("hex");
}

/** The sum Intuit will total, in cents, for the tests and a last check before sending. */
export function depositTotalCents(lines: readonly DepositLine[]): number {
  return lines.reduce((total, line) => total + line.amountCents, 0);
}
