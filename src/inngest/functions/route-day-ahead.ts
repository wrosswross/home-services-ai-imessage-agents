// Weekly route: the owner accepted Vinny's week in Village.
//
// Village emits `comms/route.moves.accepted` with the moved visits. Each
// customer's day-ahead text waits for its notice time (5 PM the day before),
// then goes through the shared sender, which re-reads nothing stale: a visit
// moved again, cancelled or already texted is skipped. sweep-open-loops sends
// anything this misses (the same sender and idempotency key).

import { inngest } from "@/inngest/client";
import { logger } from "@/lib/logger";
import { reviveRouteDates, sendRouteNotice } from "@/lib/route-moves/send-route-notices";
import { loadRouteNoticesByIds, type RouteMoveRow } from "@/lib/route-moves/route-rows";

export type RouteMovesAcceptedEventData = {
  providerProfileId: string;
  proposalId: string;
  visitIds: string[];
};

export const routeDayAhead = inngest.createFunction(
  { id: "route-day-ahead", retries: 2 },
  { event: "comms/route.moves.accepted" },
  async ({ event, step }) => {
    const data = event.data as RouteMovesAcceptedEventData;
    if (!data?.providerProfileId || !Array.isArray(data.visitIds) || data.visitIds.length === 0) {
      return { skipped: "missing_required_fields" };
    }
    const planned = (
      await step.run("load-moves", () => loadRouteNoticesByIds(data.providerProfileId, data.visitIds))
    ).map((r) => reviveRouteDates(r as unknown as RouteMoveRow));

    let sent = 0;
    for (const row of planned) {
      if (row.noticeAt && row.noticeAt.getTime() > Date.now()) {
        await step.sleepUntil(`wait-${row.id}`, row.noticeAt);
      }
      const outcome = await step.run(`send-${row.id}`, async () => {
        // Read it again after the wait: the visit may have moved or been texted.
        const [fresh] = await loadRouteNoticesByIds(data.providerProfileId, [row.id]);
        return fresh ? sendRouteNotice(reviveRouteDates(fresh), new Date()) : "skipped";
      });
      if (outcome === "sent") sent += 1;
    }
    logger.info("route_day_ahead.done", {
      tenantId: data.providerProfileId,
      proposalId: data.proposalId,
      visits: data.visitIds.length,
      sent,
    });
    return { sent };
  },
);
