import "server-only";

import type { QuickBooksLinkKind } from "@/records/db/client";

import { isImportedRecord } from "@/records/lib/import/is-imported-record";
import { prisma } from "@/records/lib/prisma";
import type { PlanInvoice, PlanLine, ReturnedPayout } from "@/records/lib/quickbooks/deposit-plan";
import { DELETED_HASH } from "@/records/lib/quickbooks/deposit-payloads";
import { collectedCents } from "@/records/lib/quickbooks/invoice-payloads";
import { SENT_INVOICE_STATUSES } from "@/records/lib/quickbooks/sync-scope";

/** Reads for the deposit pass. Every query is scoped to the business. */

export const PAYOUT_SELECT = {
  id: true,
  stripePayoutId: true,
  amountCents: true,
  arrivalDate: true,
  status: true,
  automatic: true,
  reconciledAt: true,
} as const;

export type PayoutRow = {
  id: string;
  stripePayoutId: string;
  amountCents: number;
  arrivalDate: Date;
  status: "pending" | "paid" | "failed" | "canceled";
  automatic: boolean;
  reconciledAt: Date | null;
};

export type TxnLink = {
  id: string;
  villageKind: QuickBooksLinkKind;
  villageId: string;
  qboType: string;
  qboId: string | null;
  syncToken: string | null;
  lastPushedHash: string | null;
};

export const LINK_SELECT = {
  id: true,
  villageKind: true,
  villageId: true,
  qboType: true,
  qboId: true,
  syncToken: true,
  lastPushedHash: true,
} as const;

const LINE_SELECT = {
  id: true,
  type: true,
  reportingCategory: true,
  sourceId: true,
  invoiceId: true,
  bookingId: true,
  grossCents: true,
  stripeFeeCents: true,
  applicationFeeCents: true,
  netCents: true,
  availableOn: true,
} as const;

/**
 * Most payouts one pass looks at: the newest ones (about two years of daily
 * payouts), so payouts already deposited never crowd out new ones.
 */
const MAX_PAYOUTS = 500;

/** A deposit (or journal entry) for the payout is in QuickBooks now. */
export const isStanding = (link: TxnLink | undefined): boolean =>
  Boolean(link?.qboId) && link?.lastPushedHash !== DELETED_HASH;

/**
 * Payouts arriving on or after the send-from date, plus any older one whose
 * deposit is still standing (so a late failure still takes it back out).
 */
export async function loadPayouts(
  providerProfileId: string,
  from: Date,
  standingIds: readonly string[],
): Promise<PayoutRow[]> {
  const rows = await prisma.stripePayout.findMany({
    where: {
      providerProfileId,
      OR: [
        { arrivalDate: { gte: from } },
        ...(standingIds.length > 0 ? [{ id: { in: [...standingIds] } }] : []),
      ],
    },
    select: PAYOUT_SELECT,
    orderBy: { arrivalDate: "desc" },
    take: MAX_PAYOUTS,
  });
  // Oldest first, so deposits land in QuickBooks in the order the bank saw them.
  return rows.reverse();
}

export async function loadPayoutLinks(
  connectionId: string,
  realmId: string,
): Promise<Map<string, TxnLink>> {
  const rows = await prisma.quickBooksLink.findMany({
    where: { connectionId, realmId, villageKind: "stripe_payout" },
    select: LINK_SELECT,
  });
  return new Map(rows.map((row) => [row.villageId, row]));
}

export async function loadLines(providerProfileId: string, payoutId: string): Promise<PlanLine[]> {
  return prisma.stripePayoutLine.findMany({
    where: { payoutId, payout: { providerProfileId } },
    select: LINE_SELECT,
    orderBy: [{ availableOn: "asc" }, { balanceTransactionId: "asc" }],
  });
}

/** Earlier payouts whose money came back in this one, by Stripe payout id. */
export async function loadReturned(
  providerProfileId: string,
  stripePayoutIds: readonly string[],
  payoutLinks: ReadonlyMap<string, TxnLink>,
): Promise<{ returned: Map<string, ReturnedPayout>; lines: PlanLine[] }> {
  if (stripePayoutIds.length === 0) return { returned: new Map(), lines: [] };
  const rows = await prisma.stripePayout.findMany({
    where: { providerProfileId, stripePayoutId: { in: [...stripePayoutIds] } },
    select: {
      id: true,
      stripePayoutId: true,
      amountCents: true,
      reconciledAt: true,
      lines: { select: LINE_SELECT },
    },
  });
  const returned = new Map<string, ReturnedPayout>();
  const lines: PlanLine[] = [];
  for (const row of rows) {
    returned.set(row.stripePayoutId, {
      amountCents: row.amountCents,
      reconciled: row.reconciledAt != null,
      depositStanding: isStanding(payoutLinks.get(row.id)),
      lines: row.lines,
    });
    lines.push(...row.lines);
  }
  return { returned, lines };
}

/** Pure: the same rule as sentInvoiceSince, for one row already loaded. */
export function invoiceInScope(
  invoice: {
    status: string;
    sentAt: Date | null;
    paidAt: Date | null;
    source: string | null;
    importBatchId: string | null;
  },
  from: Date,
): boolean {
  if (!(SENT_INVOICE_STATUSES as readonly string[]).includes(invoice.status)) return false;
  if (isImportedRecord(invoice)) return false;
  if (invoice.sentAt) return invoice.sentAt >= from;
  return invoice.paidAt != null && invoice.paidAt >= from;
}

/** The invoices the lines point at, with their QuickBooks payment and customer. */
export async function loadPlanInvoices(input: {
  providerProfileId: string;
  connectionId: string;
  realmId: string;
  from: Date;
  invoiceIds: readonly string[];
}): Promise<Map<string, PlanInvoice>> {
  if (input.invoiceIds.length === 0) return new Map();
  const rows = await prisma.invoice.findMany({
    where: { providerProfileId: input.providerProfileId, id: { in: [...input.invoiceIds] } },
    select: {
      id: true,
      invoiceNumber: true,
      customerId: true,
      customerName: true,
      status: true,
      sentAt: true,
      paidAt: true,
      source: true,
      importBatchId: true,
      totalCents: true,
      tipCents: true,
    },
  });
  const customerIds = rows.flatMap((row) => (row.customerId ? [row.customerId] : []));
  const links = await prisma.quickBooksLink.findMany({
    where: {
      connectionId: input.connectionId,
      realmId: input.realmId,
      OR: [
        { villageKind: "invoice_payment", villageId: { in: rows.map((row) => row.id) } },
        ...(customerIds.length > 0
          ? [{ villageKind: "customer" as const, villageId: { in: customerIds } }]
          : []),
      ],
    },
    select: { villageKind: true, villageId: true, qboId: true },
  });
  const qbo = new Map(links.map((row) => [`${row.villageKind}:${row.villageId}`, row.qboId]));
  return new Map(
    rows.map((row) => [
      row.id,
      {
        id: row.id,
        invoiceNumber: row.invoiceNumber,
        customerName: row.customerName,
        inScope: invoiceInScope(row, input.from),
        collectedCents: collectedCents(row),
        paymentQboId: qbo.get(`invoice_payment:${row.id}`) ?? null,
        customerQboId: row.customerId ? (qbo.get(`customer:${row.customerId}`) ?? null) : null,
      },
    ]),
  );
}

/** Refund receipts already in QuickBooks, keyed by payout line id. */
export async function loadRefundLinks(
  connectionId: string,
  realmId: string,
  lineIds: readonly string[],
): Promise<Map<string, TxnLink>> {
  if (lineIds.length === 0) return new Map();
  const rows = await prisma.quickBooksLink.findMany({
    where: {
      connectionId,
      realmId,
      villageKind: "invoice_refund",
      villageId: { in: [...lineIds] },
    },
    select: LINK_SELECT,
  });
  return new Map(rows.filter((row) => row.qboId).map((row) => [row.villageId, row]));
}
