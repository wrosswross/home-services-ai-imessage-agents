// After a turn, pulls durable facts about the customer out of the message
// (gate code, dog in the yard, prefers mornings) and saves them as memory
// entries. Runs off the reply path so it never slows a reply.

import { type ConversationChannel, type ConversationMode } from "@prisma/client";

import { inngest } from "@/inngest/client";
import { extractMemoryEntries } from "@/lib/memory/extract";
import { logger } from "@/lib/logger";
import type { Ctx } from "@/lib/resolver";

export const extractMemory = inngest.createFunction(
  { id: "extract-memory", retries: 1 },
  { event: "comms/memory.extract" },
  async ({ event, step }) => {
    const result = await step.run("extract", async () => {
      const ctx: Ctx = Object.freeze({
        conversationId: event.data.conversationId,
        mode: event.data.mode as ConversationMode,
        channel: (event.data.channel ?? "sms") as ConversationChannel,
        tenantId: event.data.tenantId,
        actorId: event.data.actorId,
        role: "ai" as const,
        participants: [],
        scopedToProviderProfileId: null,
      });

      return extractMemoryEntries(event.data, ctx);
    });

    logger.info("memory.extract.complete", {
      messageId: event.data.messageId,
      entriesWritten: result.entriesWritten,
    });

    return result;
  },
);
