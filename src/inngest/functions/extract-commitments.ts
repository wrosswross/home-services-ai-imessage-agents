// After a turn, reads the outbound text for promises ("I'll send the quote
// tonight") and saves them to the commitments ledger, so a later turn or the
// hourly sweep can follow up. Runs off the reply path so it never slows a reply.

import { type ConversationChannel, type ConversationMode } from "@prisma/client";

import { inngest } from "@/lib/inngest";
import { extractCommitments } from "@/lib/commitments/extract-commitments";
import type { Ctx } from "@/lib/resolver";

export type CommitmentExtractEventData = {
  tenantId: string;
  conversationId: string;
  /** Inbound author, used only for usage attribution. */
  actorId: string;
  customerActorId: string | null;
  sourceMessageId?: string | null;
  madeBy: "village" | "provider";
  outboundText: string;
  mode: string;
  channel?: string;
};

export const extractCommitmentsFn = inngest.createFunction(
  { id: "extract-commitments", retries: 1 },
  { event: "comms/commitments.extract" },
  async ({ event, step }) => {
    const data = event.data as CommitmentExtractEventData;

    return step.run("extract", async () => {
      const ctx: Ctx = Object.freeze({
        conversationId: data.conversationId,
        mode: data.mode as ConversationMode,
        channel: (data.channel ?? "sms") as ConversationChannel,
        tenantId: data.tenantId,
        actorId: data.actorId,
        role: "ai" as const,
        participants: [],
        scopedToProviderProfileId: null,
      });

      return extractCommitments(
        {
          tenantId: data.tenantId,
          conversationId: data.conversationId,
          customerActorId: data.customerActorId,
          sourceMessageId: data.sourceMessageId ?? null,
          madeBy: data.madeBy,
          outboundText: data.outboundText,
        },
        ctx,
      );
    });
  },
);
