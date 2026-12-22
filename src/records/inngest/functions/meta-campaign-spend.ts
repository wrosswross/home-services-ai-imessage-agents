import { inngest } from "@/records/inngest/client";
import { runSpendFetch } from "@/records/lib/meta/ads/fetch-spend";
import { META_SPEND_FETCH_EVENT } from "@/records/lib/meta/ads/spend-event";
import { captureException } from "@/records/lib/server/observability";

/**
 * One connection's ad spend from Ads Insights. Fanned out by
 * the daily Meta lead ads run (meta-lead-ads-health.ts) and sent once after a
 * connect. One at a time per connection, and at most three at once overall so
 * a batch of connections never hammers Meta. Throttling throws, so Inngest's
 * retry backs off and asks again; three tries, then tomorrow's run covers it.
 */
export const metaCampaignSpendFetch = inngest.createFunction(
  {
    id: "meta-campaign-spend-fetch",
    name: "Meta lead ads: read ad spend",
    retries: 3,
    concurrency: [{ key: "event.data.connectionId", limit: 1 }, { limit: 3 }],
    onFailure: async ({ event, error }) => {
      captureException(error, {
        context: "metaCampaignSpendFetch:onFailure",
        connectionId: event.data.event.data.connectionId,
      });
    },
  },
  { event: META_SPEND_FETCH_EVENT },
  async ({ event, step }) => {
    return step.run("fetch", () => runSpendFetch(event.data.connectionId));
  },
);
