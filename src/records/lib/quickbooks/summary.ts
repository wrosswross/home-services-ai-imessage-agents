import "server-only";

import {
  COLLECTED_INVOICE_STATUS,
  monthToDateWindows,
  providerZone,
} from "@/records/lib/analytics/revenue";
import { CommsNotConfiguredError, signedCommsFetch } from "@/records/lib/comms/server";
import { NeedsYouListResponseSchema } from "@/records/lib/inbox/types";
import { prisma } from "@/records/lib/prisma";
import { tallyMonth } from "@/records/lib/quickbooks/summary-totals";
import type { QuickBooksMonthTotals, QuickBooksSummary } from "@/records/lib/quickbooks/view-types";

/**
 * The connected QuickBooks screen's summary card and the Ledger line. Database
 * and Needs You only: no QuickBooks call, so it can
 * load on every open of Money.
 */

const OPEN_STATUSES = new Set(["open", "processing", undefined]);

/**
 * Open quickbooks_sync Needs You items (one per cause, kept by the messaging side),
 * with the newest one's id for the link. Null when Needs You didn't answer,
 * so the screen never shows a made-up zero.
 */
export async function loadQuickBooksNeedsYou(
  providerProfileId: string,
): Promise<{ count: number; taskId: string | null } | null> {
  try {
    const res = await signedCommsFetch(providerProfileId, "/api/inbox/needs-you", {
      method: "GET",
    });
    if (!res.ok) return null;
    const parsed = NeedsYouListResponseSchema.safeParse(await res.json());
    if (!parsed.success) return null;
    const items = parsed.data.items
      .filter((row) => row.kind === "quickbooks_sync" && OPEN_STATUSES.has(row.status))
      .sort((a, b) => Date.parse(b.sentAt) - Date.parse(a.sentAt));
    return { count: items.length, taskId: items[0]?.id ?? null };
  } catch (err) {
    if (!(err instanceof CommsNotConfiguredError)) {
      console.error("[quickbooks] needs you count failed", String(err).slice(0, 200));
    }
    return null;
  }
}

/** Collected in Village next to what Village sent to QuickBooks, this month so far. */
export async function loadMonthTotals(input: {
  providerProfileId: string;
  connectionId: string;
  realmId: string;
  timezone: string;
  now: Date;
}): Promise<QuickBooksMonthTotals> {
  const { current } = monthToDateWindows(input.now, providerZone(input.timezone));
  const invoices = await prisma.invoice.findMany({
    where: {
      providerProfileId: input.providerProfileId,
      status: COLLECTED_INVOICE_STATUS,
      paidAt: { gte: current.start, lte: input.now },
    },
    select: { id: true, totalCents: true, tipCents: true, refundedCents: true },
  });
  const ids = invoices.map((invoice) => invoice.id);
  if (ids.length === 0) {
    return tallyMonth({
      start: current.key,
      invoices,
      paymentsSent: new Set(),
      refundLines: [],
      refundsSent: new Set(),
    });
  }
  const [payments, refundLines] = await Promise.all([
    prisma.quickBooksLink.findMany({
      where: {
        connectionId: input.connectionId,
        realmId: input.realmId,
        villageKind: "invoice_payment",
        villageId: { in: ids },
        qboId: { not: null },
      },
      select: { villageId: true },
    }),
    prisma.stripePayoutLine.findMany({
      where: { invoiceId: { in: ids }, type: { in: ["refund", "payment_refund"] } },
      select: { id: true, invoiceId: true, grossCents: true },
    }),
  ]);
  const refunds =
    refundLines.length === 0
      ? []
      : await prisma.quickBooksLink.findMany({
          where: {
            connectionId: input.connectionId,
            realmId: input.realmId,
            villageKind: "invoice_refund",
            villageId: { in: refundLines.map((line) => line.id) },
            qboId: { not: null },
          },
          select: { villageId: true },
        });
  return tallyMonth({
    start: current.key,
    invoices,
    paymentsSent: new Set(payments.map((row) => row.villageId)),
    refundLines,
    refundsSent: new Set(refunds.map((row) => row.villageId)),
  });
}

export async function getQuickBooksSummary(
  providerProfileId: string,
  timezone: string,
  now: Date = new Date(),
): Promise<QuickBooksSummary> {
  const connection = await prisma.quickBooksConnection.findUnique({
    where: { providerProfileId },
    select: {
      id: true,
      realmId: true,
      status: true,
      syncStartedAt: true,
      lastSyncedAt: true,
    },
  });
  // Only a connection that is sending has anything to sum up.
  if (!connection || connection.status !== "active" || !connection.syncStartedAt) {
    return { connected: false };
  }
  const [month, needsYou] = await Promise.all([
    loadMonthTotals({
      providerProfileId,
      connectionId: connection.id,
      realmId: connection.realmId,
      timezone,
      now,
    }),
    loadQuickBooksNeedsYou(providerProfileId),
  ]);
  return {
    connected: true,
    lastSyncedAt: connection.lastSyncedAt?.toISOString() ?? null,
    firstSyncAt: connection.syncStartedAt.toISOString(),
    needsYou,
    month,
  };
}
