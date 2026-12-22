import { invoiceCollectedCents } from "@/records/lib/invoices/tip";
import type { QuickBooksMonthTotals } from "@/records/lib/quickbooks/view-types";

/**
 * Collected next to sent, for this month so far. Pure, so
 * the two numbers are tested against each other without a database.
 *
 * - Collected is Money's number: every paid invoice in the month, total plus
 *   tip less refunds (revenue.ts, invoiceCollectedCents).
 * - Sent is what Village put in QuickBooks for those same invoices: each
 *   payment it created (total plus tip, the amount on the QuickBooks
 *   Payment), less each refund receipt it created for them. When everything
 *   went, the two match to the cent; a payment that waits on the owner, or a
 *   refund whose payout hasn't arrived yet, shows as the gap.
 */

export type PaidInvoiceForTotals = {
  id: string;
  totalCents: number;
  tipCents: number | null;
  refundedCents: number | null;
};

export type RefundLineForTotals = {
  id: string;
  invoiceId: string | null;
  grossCents: number;
};

export function tallyMonth(input: {
  start: string;
  invoices: readonly PaidInvoiceForTotals[];
  /** Invoice ids whose QuickBooks Payment exists. */
  paymentsSent: ReadonlySet<string>;
  /** Stripe refund lines on those invoices. */
  refundLines: readonly RefundLineForTotals[];
  /** Refund line ids whose QuickBooks refund receipt exists. */
  refundsSent: ReadonlySet<string>;
}): QuickBooksMonthTotals {
  let collectedCents = 0;
  let collectedRefunds = 0;
  let sentCents = 0;
  let sentPayments = 0;
  for (const invoice of input.invoices) {
    collectedCents += invoiceCollectedCents(invoice);
    if ((invoice.refundedCents ?? 0) > 0) collectedRefunds += 1;
    if (input.paymentsSent.has(invoice.id)) {
      sentCents += invoice.totalCents + Math.max(0, invoice.tipCents ?? 0);
      sentPayments += 1;
    }
  }
  const inMonth = new Set(input.invoices.map((invoice) => invoice.id));
  let sentRefunds = 0;
  for (const line of input.refundLines) {
    if (!line.invoiceId || !inMonth.has(line.invoiceId)) continue;
    if (!input.refundsSent.has(line.id)) continue;
    sentCents -= Math.abs(line.grossCents);
    sentRefunds += 1;
  }
  return {
    start: input.start,
    collectedCents,
    collectedPayments: input.invoices.length,
    collectedRefunds,
    sentCents,
    sentPayments,
    sentRefunds,
  };
}

/** Minutes, hours or days since the last run, for "Last synced 2 min ago". */
export type SyncedAgo = { unit: "now" } | { unit: "minutes" | "hours" | "days"; count: number };

export function syncedAgo(at: Date | string, now: Date = new Date()): SyncedAgo {
  const ms = now.getTime() - new Date(at).getTime();
  const minutes = Math.floor(Math.max(0, ms) / 60_000);
  if (minutes < 1) return { unit: "now" };
  if (minutes < 60) return { unit: "minutes", count: minutes };
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return { unit: "hours", count: hours };
  return { unit: "days", count: Math.floor(hours / 24) };
}
