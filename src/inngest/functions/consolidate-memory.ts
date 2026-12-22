// Merges what Village has learned about one customer into a short, current
// summary. Debounced per customer, so a burst of new memories is folded in
// once, and the customer's briefing is refreshed afterwards.

import { inngest } from "@/inngest/client";
import { consolidateCustomerMemory } from "@/lib/memory/consolidate";
import { logger } from "@/lib/logger";
import type { Ctx } from "@/lib/resolver";

export const consolidateMemory = inngest.createFunction(
  {
    id: "consolidate-memory",
    retries: 1,
    debounce: {
      key: "event.data.tenantId + '-' + event.data.customerActorId",
      period: "30s",
    },
  },
  { event: "comms/memory.consolidate" },
  async ({ event, step }) => {
    const { tenantId, customerActorId } = event.data;

    const result = await step.run("consolidate", async () => {
      // Synthetic Ctx for the consolidation pipeline. Not tied to a real
      // conversation, but callClaude needs a Ctx to write UsageLedger rows.
      const ctx: Ctx = Object.freeze({
        conversationId: "consolidation",
        mode: "provider_dm" as const,
        channel: "sms" as const,
        tenantId,
        actorId: customerActorId,
        role: "ai" as const,
        participants: [],
        scopedToProviderProfileId: null,
      });

      return consolidateCustomerMemory(tenantId, customerActorId, ctx);
    });

    // Refresh the pre-computed dossier after consolidation.
    await step.run("enqueue-dossier-refresh", async () => {
      await inngest.send({
        name: "comms/dossier.refresh",
        data: { tenantId, customerActorId },
      });
    });

    logger.info("memory.consolidate.complete", {
      tenantId,
      customerActorId,
      entryCount: result.entryCount,
      tokenEstimate: result.tokenEstimate,
    });

    return result;
  },
);
