import { inngest } from "@/records/inngest/client";
import { META_RESULTS_SEND_EVENT } from "@/records/lib/meta/results/queue";
import { runMetaResultsSync } from "@/records/lib/meta/results/send";
import { captureException } from "@/records/lib/server/observability";

/**
 * Sends one connection's results to Meta.
 * Nudged after a lead, a booking or a payment, and once a day by the Meta
 * lead ads daily run (the catch-up Meta asks for: "at least once a day").
 * A burst of nudges waits a minute and runs once. One at a time per
 * connection, at most three at once overall. Throttling and Meta outages
 * throw, so the retry backs off; the rows stay pending for the next run.
 */
export const metaResultsSend = inngest.createFunction(
  {
    id: "meta-results-send",
    name: "Meta lead ads: send results to Meta",
    retries: 3,
    debounce: { key: "event.data.connectionId", period: "60s" },
    concurrency: [{ key: "event.data.connectionId", limit: 1 }, { limit: 3 }],
    onFailure: async ({ event, error }) => {
      captureException(error, {
        context: "metaResultsSend:onFailure",
        connectionId: event.data.event.data.connectionId,
      });
    },
  },
  { event: META_RESULTS_SEND_EVENT },
  async ({ event, step }) => {
    return step.run("send", () => runMetaResultsSync(event.data.connectionId));
  },
);
