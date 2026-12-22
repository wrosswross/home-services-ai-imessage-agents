import { inngest } from "@/records/inngest/client";
import { prisma } from "@/records/lib/prisma";
import { captureException } from "@/records/lib/server/observability";
import { resendStopAlert, runConnectionCheck } from "@/records/lib/meta/health/check-connection";
import { META_SPEND_FETCH_EVENT } from "@/records/lib/meta/ads/spend-event";
import { isMetaResultsOnForProvider } from "@/records/lib/meta/results/flag";
import { META_RESULTS_SEND_EVENT } from "@/records/lib/meta/results/queue";

export const META_CONNECTION_CHECK_EVENT = "village/meta-connection.check" as const;

/**
 * Meta lead ads health, daily. One event per active
 * connection, so each check retries on its own and one slow Page never holds
 * up the rest. A stopped connection's owner item is sent again (comms keys it
 * by the stop, so it never doubles) in case comms missed it the first time.
 * 10:41 UTC: morning in the US, off the hour.
 */
export const metaLeadAdsHealthDaily = inngest.createFunction(
  { id: "meta-lead-ads-health-daily", name: "Meta lead ads: daily health check" },
  { cron: "41 10 * * *" },
  async ({ step }) => {
    const rows = await step.run("list-connections", () =>
      prisma.metaPageConnection.findMany({
        where: { status: { in: ["active", "needs_reconnect"] } },
        select: { id: true, status: true },
      }),
    );
    const day = new Date().toISOString().slice(0, 10);
    const active = rows.filter((r) => r.status === "active");
    if (active.length > 0) {
      await step.sendEvent(
        "fan-out",
        active.map((row) => ({
          name: META_CONNECTION_CHECK_EVENT,
          id: `meta-check:${row.id}:${day}`,
          data: { connectionId: row.id, trigger: "daily" as const },
        })),
      );
    }
    // Ad spend for Analytics rides the same daily run: one fetch per
    // connection that has a shared ad account, each retried on its own.
    const withAds = await step.run("list-spend-connections", () =>
      prisma.metaPageConnection.findMany({
        where: { status: "active", adsTokenCiphertext: { not: null } },
        select: { id: true },
      }),
    );
    if (withAds.length > 0) {
      await step.sendEvent(
        "fan-out-spend",
        withAds.map((row) => ({
          name: META_SPEND_FETCH_EVENT,
          id: `meta-spend:${row.id}:${day}`,
          data: { connectionId: row.id, trigger: "daily" as const },
        })),
      );
    }
    // Results back to Meta: the daily catch-up, for connections with
    // results on. Off entirely until META_CAPI_ENABLED (counsel's sign-off).
    const withResults = await step.run("list-results-connections", async () => {
      const list = await prisma.metaPageConnection.findMany({
        where: { status: "active", sendResults: true },
        select: { id: true, providerProfileId: true },
      });
      return list.filter((row) => isMetaResultsOnForProvider(row.providerProfileId));
    });
    if (withResults.length > 0) {
      await step.sendEvent(
        "fan-out-results",
        withResults.map((row) => ({
          name: META_RESULTS_SEND_EVENT,
          id: `meta-results:${row.id}:${day}`,
          data: { connectionId: row.id, trigger: "daily" as const },
        })),
      );
    }
    let resent = 0;
    for (const row of rows.filter((r) => r.status === "needs_reconnect")) {
      const ok = await step.run(`resend-stop-${row.id}`, () => resendStopAlert(row.id));
      if (ok) resent += 1;
    }
    return {
      checked: active.length,
      spendFetches: withAds.length,
      resultsSends: withResults.length,
      stoppedResent: resent,
    };
  },
);

/**
 * One connection's check. Concurrency 1 per connection: a reconnect and the
 * daily run never pull at once. At most 5 checks run at a time overall, so a
 * fan-out of many connections never bursts Meta's app-level debug_token limit.
 */
export const metaConnectionCheck = inngest.createFunction(
  {
    id: "meta-connection-check",
    name: "Meta lead ads: check one connection",
    retries: 2,
    concurrency: [{ key: "event.data.connectionId", limit: 1 }, { limit: 5 }],
    onFailure: async ({ event, error }) => {
      captureException(error, {
        context: "metaConnectionCheck:onFailure",
        connectionId: event.data.event.data.connectionId,
      });
    },
  },
  { event: META_CONNECTION_CHECK_EVENT },
  async ({ event, step }) => {
    const { connectionId, trigger, gapSince } = event.data;
    return step.run("check", () =>
      runConnectionCheck(connectionId, {
        trigger,
        gapSince: gapSince ? new Date(gapSince) : null,
      }),
    );
  },
);
