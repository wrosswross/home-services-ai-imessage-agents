// Drain the Redis coalesce buffer after the burst window and emit one
// merged `comms/inbound.sms` for process-inbound-sms.

import { inngest } from "@/lib/inngest";
import { drainCoalesceBuffer, coalesceWindowMs } from "@/lib/coalesce-redis";
import { logger } from "@/lib/logger";

export const flushInboundCoalesce = inngest.createFunction(
  {
    id: "flush-inbound-coalesce",
    // Collapse rapid webhook flushes for the same sender → one drain.
    debounce: {
      key: "event.data.from + '-' + event.data.to",
      period: `${Math.max(1, Math.ceil(coalesceWindowMs() / 1000))}s`,
    },
    retries: 2,
  },
  { event: "comms/inbound.sms.coalesce" },
  async ({ event, step }) => {
    // Debounce already waited for the burst window to go quiet.
    const merged = await step.run("drain-buffer", async () => {
      return drainCoalesceBuffer(event.data.from, event.data.to);
    });

    if (!merged) {
      logger.info("coalesce.flush_empty", {
        from: event.data.from,
        to: event.data.to,
      });
      return { empty: true };
    }

    await step.run("emit-merged-inbound", async () => {
      await inngest.send({
        name: "comms/inbound.sms",
        data: merged,
      });
    });

    return {
      messageSid: merged.messageSid,
      coalescedCount: (merged.coalescedSids?.length ?? 1),
    };
  },
);
