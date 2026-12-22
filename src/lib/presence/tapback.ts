// Send an iMessage tapback on an inbound message and record it as an outbound
// comms.messages row (body "TAPBACK: love", sid "tapback:<inbound sid>").
// The row is what the reaction policy counts, and the sid makes a retried
// Inngest step a no-op instead of a second tapback.

import { Prisma } from "@prisma/client";

import { tapbackMarkerBody, type TapbackReaction } from "@/agents/shared/tapback-directive";
import type { TapbackFn } from "@/agents/shared/run-loop";
import { blooioSendReaction } from "@/lib/channels/blooio/client";
import { env } from "@/lib/env";
import { logger } from "@/lib/logger";
import { prisma } from "@/lib/prisma";

import {
  DEFAULT_TAPBACK_WINDOW,
  evaluateTapbackPolicy,
  tapbackMarkerSid,
} from "./reaction-policy";

export type SendTapbackInput = {
  conversationId: string;
  /** Village line the chat runs on (X-From-Number). */
  fromPhoneE164: string;
  /** Blooio chat id. For a 1:1 chat, the person's E.164 phone. */
  chatId: string;
  /** Blooio id of the inbound message the tapback lands on. */
  inboundMessageSid: string;
  reaction: TapbackReaction;
};

export type SendTapbackResult =
  | { sent: true }
  | {
      sent: false;
      reason:
        | "already_sent"
        | "policy_consecutive"
        | "policy_window_cap"
        | "transport_failed"
        | "error";
    };

const isDevSink = (): boolean =>
  env.NODE_ENV !== "production" && env.BLOOIO_DEV_SINK === "1";

/** Send and record one tapback, skipping the rate policy. Never throws. */
export async function sendTapback(input: SendTapbackInput): Promise<SendTapbackResult> {
  try {
    const markerSid = tapbackMarkerSid(input.inboundMessageSid);
    const already = await prisma.message.findUnique({
      where: { blooioMessageSid: markerSid },
      select: { id: true },
    });
    if (already) return { sent: false, reason: "already_sent" };

    if (!isDevSink()) {
      const transport = await blooioSendReaction(
        input.chatId,
        input.inboundMessageSid,
        input.reaction,
        { fromPhoneE164: input.fromPhoneE164 },
      );
      if (!transport.ok) {
        logger.warn("presence.tapback_transport_failed", {
          conversationId: input.conversationId,
          reaction: input.reaction,
          error: transport.error,
        });
        return { sent: false, reason: "transport_failed" };
      }
    }

    try {
      await prisma.message.create({
        data: {
          conversationId: input.conversationId,
          channel: "sms",
          direction: "outbound",
          authorActorId: null,
          status: "sent",
          body: tapbackMarkerBody(input.reaction),
          blooioMessageSid: markerSid,
          toolCalls: [],
        },
        select: { id: true },
      });
    } catch (err) {
      // A concurrent retry recorded it first. The tapback itself went out.
      if (
        !(err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002")
      ) {
        throw err;
      }
    }

    logger.info("presence.tapback_sent", {
      conversationId: input.conversationId,
      reaction: input.reaction,
    });
    return { sent: true };
  } catch (err) {
    logger.warn("presence.tapback_error", {
      conversationId: input.conversationId,
      err: err instanceof Error ? err.message : String(err),
    });
    return { sent: false, reason: "error" };
  }
}

/** Village's latest outbound rows, newest first, for the rate policy. */
async function loadRecentVillageOutbounds(conversationId: string, take: number) {
  return prisma.message.findMany({
    where: { conversationId, direction: "outbound" },
    orderBy: { createdAt: "desc" },
    take,
    select: { body: true, blooioMessageSid: true },
  });
}

/** Agent-requested tapback: rate policy first, then send. Never throws. */
export async function sendAgentTapback(
  input: SendTapbackInput,
): Promise<SendTapbackResult> {
  try {
    const recent = await loadRecentVillageOutbounds(
      input.conversationId,
      DEFAULT_TAPBACK_WINDOW,
    );
    const decision = evaluateTapbackPolicy(recent);
    if (!decision.allowed) {
      logger.info("presence.tapback_denied", {
        conversationId: input.conversationId,
        reaction: input.reaction,
        reason: decision.reason,
      });
      return {
        sent: false,
        reason:
          decision.reason === "consecutive" ? "policy_consecutive" : "policy_window_cap",
      };
    }
  } catch (err) {
    logger.warn("presence.tapback_policy_error", {
      conversationId: input.conversationId,
      err: err instanceof Error ? err.message : String(err),
    });
    return { sent: false, reason: "error" };
  }
  return sendTapback(input);
}

const TAPBACK_MODES = new Set([
  "homeowner_dm",
  "provider_dm",
  "crew_dm",
  "parent_dm",
  "customer_group",
  "team_group",
]);

// Tapbacks are an iMessage feature. Unknown / pending still try (most of the
// shared line's traffic is iMessage, and a failed POST is harmless).
const NON_TAPBACK_PROTOCOLS = new Set(["sms", "rcs"]);

/**
 * The onTapback callback for one inbound text turn, or undefined when this chat
 * cannot take a tapback (other modes, SMS / RCS senders). For a group, chatId
 * is the group id. Without it the agent's TAPBACK line is still stripped; a
 * tapback-only turn stays silent.
 */
export function createAgentTapbackSender(input: {
  conversationId: string;
  mode: string;
  isGroup?: boolean;
  protocol?: string | null;
  fromPhoneE164: string;
  chatId: string;
  inboundMessageSid: string;
}): TapbackFn | undefined {
  if (!TAPBACK_MODES.has(input.mode)) return undefined;
  const protocol = input.protocol?.trim().toLowerCase();
  if (protocol && NON_TAPBACK_PROTOCOLS.has(protocol)) return undefined;
  if (!input.inboundMessageSid.trim() || !input.chatId.trim()) return undefined;
  return async (reaction) => {
    await sendAgentTapback({
      conversationId: input.conversationId,
      fromPhoneE164: input.fromPhoneE164,
      chatId: input.chatId,
      inboundMessageSid: input.inboundMessageSid,
      reaction,
    });
  };
}
