import { RetryAfterError } from "inngest";

import { inngest } from "@/records/inngest/client";
import { prisma } from "@/records/lib/prisma";
import { QboThrottledError } from "@/records/lib/quickbooks/api";
import { qboEnvironment } from "@/records/lib/quickbooks/config";
import { clearStalePendingGrants } from "@/records/lib/quickbooks/different-company";
import { QUICKBOOKS_SYNC_EVENT } from "@/records/lib/quickbooks/queue";
import { runQuickBooksSync } from "@/records/lib/quickbooks/run-sync";
import { pruneSyncEvents } from "@/records/lib/quickbooks/sync-events";
import { captureException } from "@/records/lib/server/observability";

/** Steps per run before it hands over to a fresh run (Inngest caps steps per run). */
const STEPS_PER_RUN = 20;
const WRITES_PER_STEP = 25;

/**
 * Customers and items to QuickBooks for one connection. Nudged by
 * Start sending, a reconnect, a customer edit, an invoice send and the hourly
 * sweep. A burst of nudges waits 10 seconds and runs once. One run at a time
 * per connection (so two never make the same customer), at most five at once
 * overall. Each step does up to 25 writes about 150 ms apart; a big first
 * sync carries on in a new run. Intuit's 429 waits as long as Intuit asks.
 * The token comes through the connection's refresh lease (tokens.ts), so a
 * run never races another refresh.
 */
export const quickbooksSync = inngest.createFunction(
  {
    id: "quickbooks-sync",
    name: "QuickBooks: send customers, items, invoices and payments",
    retries: 4,
    debounce: { key: "event.data.connectionId", period: "10s" },
    concurrency: [{ key: "event.data.connectionId", limit: 1 }, { limit: 5 }],
    onFailure: async ({ event, error }) => {
      captureException(error, {
        context: "quickbooksSync:onFailure",
        connectionId: event.data.event.data.connectionId,
      });
    },
  },
  { event: QUICKBOOKS_SYNC_EVENT },
  async ({ event, step }) => {
    const connectionId = String(event.data.connectionId);
    for (let i = 0; i < STEPS_PER_RUN; i += 1) {
      const result = await step.run(`push-${i}`, async () => {
        try {
          return await runQuickBooksSync(connectionId, { maxWrites: WRITES_PER_STEP });
        } catch (err) {
          if (err instanceof QboThrottledError) {
            throw new RetryAfterError("QuickBooks is busy", err.retryAfterMs);
          }
          throw err;
        }
      });
      if (result.state !== "more") return result;
    }
    await step.sendEvent("continue", {
      name: QUICKBOOKS_SYNC_EVENT,
      data: { connectionId, trigger: "continue" },
    });
    return { state: "more" as const };
  },
);

/**
 * A nudge for every connection that is sending (the catch-up for edits made
 * outside the routes that nudge), held "different company" grants given
 * back, and sync events past 90 days removed. Hourly at :37 with production
 * QuickBooks keys; once a day while the app is on sandbox keys, since only
 * test companies connect then and every run costs Inngest executions.
 */
export const QUICKBOOKS_SWEEP_CRON =
  qboEnvironment() === "production" ? "37 * * * *" : "37 10 * * *";

export const quickbooksSyncSweep = inngest.createFunction(
  { id: "quickbooks-sync-sweep", name: "QuickBooks: sweep" },
  { cron: QUICKBOOKS_SWEEP_CRON },
  async ({ step }) => {
    const rows = await step.run("list-connections", () =>
      prisma.quickBooksConnection.findMany({
        where: {
          status: "active",
          syncStartedAt: { not: null },
          providerProfile: { user: { isActive: true } },
        },
        select: { id: true },
      }),
    );
    const hour = new Date().toISOString().slice(0, 13);
    if (rows.length > 0) {
      await step.sendEvent(
        "fan-out",
        rows.map((row) => ({
          name: QUICKBOOKS_SYNC_EVENT,
          id: `qbo-sync:${row.id}:${hour}`,
          data: { connectionId: row.id, trigger: "hourly" as const },
        })),
      );
    }
    const released = await step.run("release-held-grants", () => clearStalePendingGrants());
    const pruned = await step.run("prune-events", () => pruneSyncEvents());
    return { nudged: rows.length, released, pruned };
  },
);
