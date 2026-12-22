import "server-only";

import { prisma } from "@/records/lib/prisma";
import { listQboCustomers, listQboItems } from "@/records/lib/quickbooks/entities";
import { once, type SyncContext } from "@/records/lib/quickbooks/sync-context";
import { syncCustomers } from "@/records/lib/quickbooks/sync-customers";
import { syncDeposits } from "@/records/lib/quickbooks/sync-deposits";
import { loadLastEvents } from "@/records/lib/quickbooks/sync-events";
import { syncInvoices } from "@/records/lib/quickbooks/sync-invoices";
import { syncItems } from "@/records/lib/quickbooks/sync-items";
import {
  loadScopeCustomers,
  loadScopeItems,
  loadScopeLinks,
  syncFromInstant,
} from "@/records/lib/quickbooks/sync-scope";
import { isQuickBooksOnForProvider } from "@/records/lib/quickbooks/rollout";
import { QboNeedsReconnectError } from "@/records/lib/quickbooks/tokens";

/**
 * One pass of the push for a connection: items and customers,
 * then invoices and payments, then deposits for Stripe payouts
 *. Runs
 * only after the owner tapped Start sending, and only while connected.
 * Items go first, then customers. Each pass does at most `maxWrites` Intuit
 * writes and answers "more" when there's work left, so the Inngest function
 * can split a big first sync into steps. Reads happen at most once a pass
 * and only when something needs matching.
 *
 * Disconnected, refused, or QuickBooks off for the business (rollout list or
 * plan): "stopped". Nothing is marked failed, so the work
 * is still there and goes, in order, after the owner reconnects.
 */

export type SyncRunResult = {
  state: "done" | "more" | "stopped" | "not_started";
  writes: number;
};

/** About 6 writes a second: under Intuit's 10 a second and 500 a minute per company. */
export const WRITE_GAP_MS = 150;

export async function runQuickBooksSync(
  connectionId: string,
  options: { maxWrites?: number; sleep?: (ms: number) => Promise<void>; now?: () => Date } = {},
): Promise<SyncRunResult> {
  const now = options.now ?? (() => new Date());
  const sleep =
    options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const connection = await prisma.quickBooksConnection.findUnique({
    where: { id: connectionId },
    select: {
      id: true,
      status: true,
      realmId: true,
      syncFrom: true,
      syncStartedAt: true,
      incomeAccountId: true,
      otherServicesItemId: true,
      tipItemId: true,
      discountItemId: true,
      paymentMethodIds: true,
      companyCountry: true,
      depositAccountId: true,
      refundItemId: true,
      stripeFeesAccountId: true,
      villageFeesAccountId: true,
      refundsClearingAccountId: true,
      disputesAccountId: true,
      cardPaymentsToCheckAccountId: true,
      stripeBalanceClearingAccountId: true,
      providerProfileId: true,
      providerProfile: {
        select: {
          id: true,
          tier: true,
          planSource: true,
          timezone: true,
          user: { select: { isActive: true } },
        },
      },
    },
  });
  if (!connection || connection.status !== "active") return { state: "stopped", writes: 0 };
  // The rollout list and the plan (Pro) are checked here too, not only at
  // connect: a business taken off the list, or one that left Pro, stops
  // sending on its next run. Nothing is marked failed, so it carries on if
  // QuickBooks comes back on.
  if (!isQuickBooksOnForProvider(connection.providerProfile)) {
    return { state: "stopped", writes: 0 };
  }
  // A deactivated account sends nothing during its 30 days before deletion.
  // The purge then revokes the grant; if the owner comes back, sending resumes.
  if (!connection.providerProfile.user.isActive) return { state: "stopped", writes: 0 };
  if (!connection.syncStartedAt || !connection.syncFrom) return { state: "not_started", writes: 0 };

  const from = syncFromInstant(connection.syncFrom, connection.providerProfile.timezone);
  const [customers, items, links] = await Promise.all([
    loadScopeCustomers(connection.providerProfileId, from),
    loadScopeItems(connection.providerProfileId),
    loadScopeLinks(connection.id, connection.realmId),
  ]);
  const lastEvents = await loadLastEvents(connection.id, [
    ...customers.map((row) => row.id),
    ...items.map((row) => row.id),
  ]);

  let writes = 0;
  const ctx: SyncContext = {
    connectionId: connection.id,
    realmId: connection.realmId,
    incomeAccountId: connection.incomeAccountId,
    now,
    pace: async () => {
      if (writes > 0) await sleep(WRITE_GAP_MS);
      writes += 1;
    },
    budget: { left: options.maxWrites ?? 25, used: 0 },
    lastEvents,
    qboCustomers: once(() => listQboCustomers(connection.id)),
    qboItems: once(() => listQboItems(connection.id)),
  };

  let state: "done" | "more";
  try {
    state = await syncItems(ctx, items, links, connection.otherServicesItemId);
    if (state === "done") state = await syncCustomers(ctx, customers, links);
    // Invoices and payments, once their customers and items are in.
    if (state === "done") {
      const fresh = await prisma.quickBooksConnection.findUnique({
        where: { id: connection.id },
        select: { otherServicesItemId: true },
      });
      state = await syncInvoices(ctx, {
        providerProfileId: connection.providerProfileId,
        timeZone: connection.providerProfile.timezone,
        from,
        connection: {
          otherServicesItemId: fresh?.otherServicesItemId ?? connection.otherServicesItemId,
          tipItemId: connection.tipItemId,
          discountItemId: connection.discountItemId,
          paymentMethodIds: connection.paymentMethodIds,
          companyCountry: connection.companyCountry ?? null,
        },
      });
    }
    // A payout's deposit goes once every payment in it is in.
    if (state === "done") {
      state = await syncDeposits(ctx, {
        providerProfileId: connection.providerProfileId,
        timeZone: connection.providerProfile.timezone,
        from,
        connection: {
          depositAccountId: connection.depositAccountId,
          refundItemId: connection.refundItemId,
          accounts: {
            stripe_fees: connection.stripeFeesAccountId ?? undefined,
            village_fees: connection.villageFeesAccountId ?? undefined,
            refunds_clearing: connection.refundsClearingAccountId ?? undefined,
            disputes: connection.disputesAccountId ?? undefined,
            card_payments_to_check: connection.cardPaymentsToCheckAccountId ?? undefined,
            stripe_balance_clearing: connection.stripeBalanceClearingAccountId ?? undefined,
          },
        },
      });
    }
  } catch (err) {
    if (err instanceof QboNeedsReconnectError) return { state: "stopped", writes };
    throw err;
  } finally {
    if (writes > 0) {
      await prisma.quickBooksConnection.update({
        where: { id: connection.id },
        data: { lastSyncedAt: now() },
      });
    }
  }
  return { state, writes };
}
