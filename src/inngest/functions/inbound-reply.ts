// Persist inbound/outbound SMS and dispatch the mode agent. Shared by the
// hot inbound-turn step and the legacy per-step path.

import { runCrewAgent } from "@/agents/crew/run";
import { runCustomerGroupAgent } from "@/agents/customer-group/run";
import { runHomeownerAgent } from "@/agents/homeowner/run";
import { runParentAgent } from "@/agents/parent/run";
import { runProviderAgent } from "@/agents/provider/run";
import { runTeamGroupAgent } from "@/agents/team-group/run";
import type {
  AgentLoopResult,
  SerializedToolCall,
  TapbackFn,
  ThreadSendFn,
} from "@/agents/shared/run-loop";
import { attachmentMarker, resolveAttachmentMetadata } from "@/lib/channels/attachment-metadata";
import {
  beginGroupSetup,
  getGroupSetupState,
  handleGroupSetupAnswer,
  isGroupSetupNeeded,
  markGroupSetupDone,
} from "@/lib/group/setup";
import { prisma } from "@/lib/prisma";
import type { Ctx } from "@/lib/resolver";

export type InboundSmsEventData = {
  messageSid: string;
  from: string;
  to: string;
  body?: string;
  isGroup?: boolean;
  groupId?: string | null;
  participants?: Array<{ identifier?: string; name?: string | null }>;
  attachmentUrls?: string[];
  /** Blooio's message timestamp (ISO). */
  receivedAt?: string;
  /** Server clock when the webhook arrived (ISO); the reply-latency start. */
  webhookAt?: string;
};

export type PersistedInbound = {
  id: string;
  attachmentMeta: Array<{
    url: string;
    mimeType: string;
    sizeBytes: number;
  }>;
};

export async function persistInboundSmsMessage(opts: {
  conversationId: string;
  actorId: string;
  messageSid: string;
  cleanBody: string;
  attachmentUrls: string[];
}): Promise<PersistedInbound> {
  const attachmentMeta = await Promise.all(
    opts.attachmentUrls.map(async (url) => ({
      url,
      ...(await resolveAttachmentMetadata(url)),
    })),
  );

  const bodyWithMarkers =
    attachmentMeta.length > 0
      ? `${opts.cleanBody ? opts.cleanBody + "\n" : ""}${attachmentMeta
          .map((a) => attachmentMarker(a.url, a.mimeType))
          .join(" ")}`
      : opts.cleanBody;

  let inboundMsg: { id: string };
  try {
    inboundMsg = await prisma.message.create({
      data: {
        conversationId: opts.conversationId,
        channel: "sms",
        direction: "inbound",
        authorActorId: opts.actorId,
        status: "received",
        body: bodyWithMarkers,
        blooioMessageSid: opts.messageSid,
        toolCalls: [],
      },
      select: { id: true },
    });
  } catch (err) {
    if (!isUniqueViolation(err)) throw err;
    // A retried step already wrote this row. Reuse it instead of failing
    // every retry on the unique sid (which used to leave the person with no
    // reply). Its attachments were written with it, so do not add them again.
    const existing = await prisma.message.findFirst({
      where: { blooioMessageSid: opts.messageSid },
      select: { id: true },
    });
    if (!existing) throw err;
    return { id: existing.id, attachmentMeta };
  }

  for (const att of attachmentMeta) {
    await prisma.messageAttachment.create({
      data: {
        messageId: inboundMsg.id,
        storageUrl: att.url,
        filename: att.url.split("/").pop() ?? "attachment",
        mimeType: att.mimeType,
        sizeBytes: att.sizeBytes,
        exifStripped: false,
      },
    });
  }

  return { ...inboundMsg, attachmentMeta };
}

export type OutboundSmsRecord = {
  conversationId: string;
  body: string;
  status: "sent" | "failed";
  blooioMessageSid: string | null;
  errorReason: string | null;
  toolCalls: SerializedToolCall[];
};

/**
 * Persist one outbound reply. Idempotent on blooio_message_sid: a retried
 * send with the same Idempotency-Key gets Blooio's replay (same message id),
 * so the row from the first attempt is reused. An empty sid (failed send) is
 * stored as null so two failed sends never collide on the unique column.
 */
export async function persistOutboundSmsMessage(
  record: OutboundSmsRecord,
): Promise<{ id: string }> {
  const sid = record.blooioMessageSid || null;
  try {
    return await prisma.message.create({
      data: {
        conversationId: record.conversationId,
        channel: "sms",
        direction: "outbound",
        authorActorId: null, // null = Village/AI system
        status: record.status,
        body: record.body,
        blooioMessageSid: sid,
        errorReason: record.errorReason,
        // Tool calls let loadConversationHistory rebuild the multi-turn
        // tool-use context on later turns.
        toolCalls: record.toolCalls as unknown as never,
      },
      select: { id: true },
    });
  } catch (err) {
    if (!sid || !isUniqueViolation(err)) throw err;
    const existing = await prisma.message.findFirst({
      where: { blooioMessageSid: sid },
      select: { id: true },
    });
    if (!existing) throw err;
    return existing;
  }
}

function isUniqueViolation(err: unknown): boolean {
  return (
    typeof err === "object" &&
    err !== null &&
    (err as { code?: unknown }).code === "P2002"
  );
}

export function bodyWithAttachmentMarkers(
  body: string,
  attachmentMeta: PersistedInbound["attachmentMeta"],
): string {
  if (attachmentMeta.length === 0) return body;
  return `${body ? body + "\n" : ""}${attachmentMeta
    .map((a) => attachmentMarker(a.url, a.mimeType))
    .join(" ")}`;
}

export async function generateInboundReply(opts: {
  ctx: Ctx;
  event: InboundSmsEventData;
  bodyWithMarkers: string;
  cleanBody: string;
  onThreadSend?: ThreadSendFn;
  /** iMessage only: send a tapback the agent asks for (policy permitting). */
  onTapback?: TapbackFn;
}): Promise<AgentLoopResult> {
  const { ctx, event, bodyWithMarkers, onThreadSend, onTapback } = opts;
  const isGroupChat = event.isGroup ?? false;
  const replyGroupId = event.groupId ?? null;

  if (ctx.mode === "homeowner_dm") {
    return runHomeownerAgent(ctx, bodyWithMarkers, { onTapback });
  }
  if (ctx.mode === "provider_dm") {
    return runProviderAgent(ctx, bodyWithMarkers, {
      inboundMessageSid: event.messageSid,
      meter: event.messageSid ? { runId: `sms:${event.messageSid}`, source: "sms" } : undefined,
      onThreadSend,
      onTapback,
    });
  }
  if (ctx.mode === "parent_dm") {
    return runParentAgent(ctx, bodyWithMarkers, { onTapback });
  }
  if (ctx.mode === "crew_dm") {
    return runCrewAgent(ctx, bodyWithMarkers, {
      inboundTransportMessageId: event.messageSid,
      onTapback,
    });
  }

  if (ctx.mode === "customer_group" || ctx.mode === "team_group") {
    const participants = event.participants ?? [];

    if (isGroupChat && replyGroupId) {
      const setupState = await getGroupSetupState(ctx.conversationId);

      if (setupState === null) {
        const needed = await isGroupSetupNeeded(participants, event.to);
        if (needed) {
          await beginGroupSetup(ctx.conversationId, participants, event.to);
          return {
            text: "One quick question before I get started: are the other people in this chat crew members or a customer? Reply 'crew' or 'customer'.",
            toolCalls: [],
          };
        }
        await markGroupSetupDone(ctx.conversationId);
      } else if (setupState === "awaiting_answer") {
        return handleGroupSetupAnswer(ctx, bodyWithMarkers, participants, event.to);
      }

      if (ctx.mode === "customer_group") {
        const { handleCustomerRescheduleConsent } = await import(
          "@/lib/calendar/handle-reschedule-consent"
        );
        const consent = await handleCustomerRescheduleConsent(
          ctx,
          bodyWithMarkers,
          event.messageSid,
        );
        if (consent) return consent;

        return runCustomerGroupAgent(ctx, bodyWithMarkers, {
          senderPhone: event.from,
          participants,
          groupId: replyGroupId,
          blooioMessageId: event.messageSid,
          onThreadSend,
          onTapback,
        });
      }
      if (ctx.mode === "team_group") {
        return runTeamGroupAgent(ctx, bodyWithMarkers, {
          senderPhone: event.from,
          participants,
          groupId: replyGroupId,
          inboundTransportMessageId: event.messageSid,
          onTapback,
        });
      }
    }
  }

  // No agent handles this combination (for example a group mode on a message
  // that arrived without a group id), so stay silent.
  return { text: null, toolCalls: [] };
}

export function inboundReplyTo(event: InboundSmsEventData): string {
  const isGroup = event.isGroup ?? false;
  const groupId = event.groupId ?? null;
  return isGroup && groupId ? groupId : event.from;
}
