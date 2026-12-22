// Persistence + post-turn events for one in-app assistant chat turn.
//
// Mirrors the SMS pipeline so history reconstruction, task-sync, commitments,
// and memory extraction keep working for app-channel turns. Shared hooks go
// through finalizeTurn(); this module adds app-only outbound persist +
// auto-title. GUARDRAIL: this module never dispatches Blooio; the agent's
// own reply reaches the provider over the SSE stream only. Relay tools
// (relay_to_customer) still message the customer from inside their own
// handlers; those surface as tool events in the stream.

import type { AgentLoopResult } from "@/agents/shared/run-loop";
import { stripEmDashes } from "@/agents/shared/strip-em-dashes";
import { finalizeTurn } from "@/lib/agents/finalize-turn";
import { logger } from "@/lib/logger";
import { prisma } from "@/lib/prisma";
import type { Ctx } from "@/lib/resolver";

import { maybeAutoTitleSession } from "./sessions";

/** Persist the provider's inbound app message; returns the message id. */
export async function persistAppInbound(
  ctx: Ctx,
  text: string,
): Promise<string> {
  const message = await prisma.message.create({
    data: {
      conversationId: ctx.conversationId,
      channel: "app",
      direction: "inbound",
      authorActorId: ctx.actorId,
      status: "received",
      body: text,
      toolCalls: [],
    },
    select: { id: true },
  });
  return message.id;
}

export type FinalizeAppChatTurnInput = {
  ctx: Ctx;
  inboundMessageId: string;
  userText: string;
  result: AgentLoopResult;
  receivedAt: Date;
};

/**
 * Persist the outbound reply and fire the shared continuity-spine hooks via
 * finalizeTurn, then run app-only first-exchange auto-titling.
 */
export async function finalizeAppChatTurn(
  input: FinalizeAppChatTurnInput,
): Promise<void> {
  const { ctx, inboundMessageId, userText, result, receivedAt } = input;
  const replyText = result.text ? stripEmDashes(result.text) : result.text;

  let outboundMessageId: string | null = null;
  if (replyText || result.toolCalls.length > 0) {
    const outbound = await prisma.message.create({
      data: {
        conversationId: ctx.conversationId,
        channel: "app",
        direction: "outbound",
        authorActorId: null, // null = Village/AI system
        status: "sent",
        body: replyText,
        // Persisted so loadConversationHistory reconstructs multi-turn
        // tool-use context on later turns, same as the SMS path.
        toolCalls: result.toolCalls as unknown as never,
      },
      select: { id: true },
    });
    outboundMessageId = outbound.id;
  }

  await finalizeTurn({
    conversationId: ctx.conversationId,
    tenantId: ctx.tenantId,
    mode: ctx.mode,
    channel: "app",
    actorId: ctx.actorId,
    role: ctx.role,
    participants: ctx.participants,
    inboundBody: userText,
    replyBody: replyText,
    inboundMessageId,
    outboundMessageId,
    toolCalls: result.toolCalls,
    inboundMessageSid: `app:${inboundMessageId}`,
    lastInboundAt: receivedAt,
  });

  await maybeAutoTitleSession(ctx, userText, replyText).catch((err) => {
    logger.warn("assistant.finalize_auto_title_failed", {
      conversationId: ctx.conversationId,
      error: err instanceof Error ? err.message : String(err),
    });
  });
}
