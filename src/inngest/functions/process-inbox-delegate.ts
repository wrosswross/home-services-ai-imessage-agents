// Runs a request the owner made from their inbox ("reply to her", "send the
// quote") through the provider agent, and records what happened on the
// task's timeline. One at a time per owner thread.

import { blooioAdapter } from "@/lib/channels/blooio/adapter";
import {
  blooioChatIdFromStoredSid,
  startTypingPulse,
} from "@/lib/channels/blooio/client";
import { inngest } from "@/lib/inngest";
import { isEvalMode } from "@/lib/delivery/is-eval-mode";
import { getSmsSenderAddress } from "@/lib/delivery/sms-sender";
import { logger } from "@/lib/logger";
import { prisma } from "@/lib/prisma";
import { resolveContext } from "@/lib/resolver";
import { stripEmDashes } from "@/agents/shared/strip-em-dashes";
import { runProviderAgent } from "@/agents/provider/run";
import type { InboxDelegateContext } from "@/lib/inbox/delegate-context";
import { autoResolveInboxTasksOnCompletion } from "@/lib/inbox/auto-resolve-inbox-task";
import {
  clipEventSummary,
  mirrorDelegateConversationEvent,
  recordTaskEvent,
} from "@/lib/inbox/task-events";

export type InboxDelegateEventData = {
  delegateId: string;
  tenantId: string;
  providerActorId: string;
  providerThreadId: string;
  referencedConversationId?: string;
  customerActorId?: string;
  quickAction?: string;
  composedBody: string;
  inboxContext: InboxDelegateContext;
  taskId?: string;
  /**
   * False when the ask came from a group and is answered in the owner's own
   * thread: the group must not see Village typing.
   */
  typingInReferencedConversation?: boolean;
};

export const processInboxDelegate = inngest.createFunction(
  {
    id: "process-inbox-delegate",
    retries: 2,
    concurrency: [{ key: "event.data.providerThreadId", limit: 1 }],
    onFailure: async ({ event }) => {
      const data = event.data.event.data as InboxDelegateEventData;
      if (data.taskId) {
        await recordTaskEvent({
          tenantId: data.tenantId,
          taskId: data.taskId,
          kind: "village_error",
          body: "Village hit an error processing this request. Try again or handle it directly.",
          delegateId: data.delegateId,
        });
      }
    },
  },
  { event: "comms/inbox.delegate" },
  async ({ event, step }) => {
    const data = event.data as InboxDelegateEventData;

    // Every early exit must land on the task, or the app shows "working on it"
    // forever for a request that was dropped.
    const recordGiveUp = async (reason: string, body: string) => {
      if (!data.taskId) return;
      await step.run(`record-give-up-${reason}`, async () => {
        await recordTaskEvent({
          tenantId: data.tenantId,
          taskId: data.taskId!,
          kind: "village_error",
          body,
          delegateId: data.delegateId,
          metadata: { reason },
        });
      });
    };

    const providerThread = await step.run("load-provider-thread", async () => {
      return prisma.conversation.findFirst({
        where: {
          id: data.providerThreadId,
          tenantId: data.tenantId,
          mode: "provider_dm",
          active: true,
        },
        select: {
          id: true,
          blooioSid: true,
          primaryChannel: true,
        },
      });
    });

    if (!providerThread) {
      logger.warn("inbox_delegate.provider_thread_missing", {
        delegateId: data.delegateId,
        tenantId: data.tenantId,
        providerThreadId: data.providerThreadId,
      });
      await recordGiveUp(
        "provider_thread_missing",
        "Vinny couldn't open your thread to work on this. Try again in a minute.",
      );
      return { ok: false, reason: "provider_thread_missing" };
    }

    const endpointAndActor = await step.run("load-provider-endpoint", async () => {
      const [providerActor, senderAddress] = await Promise.all([
        prisma.actor.findUnique({
          where: { id: data.providerActorId },
          select: { phoneE164: true },
        }),
        getSmsSenderAddress(data.tenantId),
      ]);

      return { providerActor, senderAddress };
    });

    if (!endpointAndActor.providerActor?.phoneE164 || !endpointAndActor.senderAddress) {
      logger.warn("inbox_delegate.endpoint_missing", {
        delegateId: data.delegateId,
        tenantId: data.tenantId,
      });
      await recordGiveUp(
        "endpoint_missing",
        "Vinny needs your mobile number on your profile to act for you. Add it in Settings, then try again.",
      );
      return { ok: false, reason: "endpoint_missing" };
    }

    const now = new Date();

    await step.run("persist-inbound", async () => {
      await prisma.message.create({
        data: {
          conversationId: providerThread.id,
          channel: "sms",
          direction: "inbound",
          authorActorId: data.providerActorId,
          status: "delivered",
          body: data.composedBody,
          blooioMessageSid: `inbox-delegate:${data.delegateId}`,
          toolCalls: [],
        },
      });
    });

    const ctx = await step.run("resolve-context", async () => {
      return resolveContext({
        channel: "sms",
        fromPhoneE164: endpointAndActor.providerActor!.phoneE164!,
        toPhoneE164: endpointAndActor.senderAddress!,
        blooioMessageSid: `inbox-delegate:${data.delegateId}`,
        blooioConversationSid:
          providerThread.blooioSid ??
          `${endpointAndActor.providerActor!.phoneE164!}_${endpointAndActor.senderAddress!}`,
        body: data.composedBody,
        receivedAt: now,
      });
    });

    if (!ctx) {
      logger.warn("inbox_delegate.ctx_not_resolved", {
        delegateId: data.delegateId,
        tenantId: data.tenantId,
      });
      await recordGiveUp(
        "ctx_not_resolved",
        "Vinny couldn't load this customer's details. Try again, or handle it directly.",
      );
      return { ok: false, reason: "ctx_not_resolved" };
    }

    let stopTyping: (() => void) | null = null;
    if (data.referencedConversationId && data.typingInReferencedConversation !== false) {
      const referenced = await step.run("load-referenced-conversation", async () => {
        return prisma.conversation.findFirst({
          where: { id: data.referencedConversationId, tenantId: data.tenantId },
          select: {
            blooioSid: true,
            participants: {
              where: {
                removedAt: null,
                role: { in: ["homeowner", "crew", "parent"] },
              },
              take: 1,
              select: {
                phoneE164: true,
                actor: { select: { phoneE164: true } },
              },
            },
          },
        });
      });
      const chatId = blooioChatIdFromStoredSid(
        referenced?.blooioSid ?? null,
        referenced?.participants[0]?.phoneE164 ??
          referenced?.participants[0]?.actor.phoneE164 ??
          null,
      );
      if (chatId) {
        stopTyping = startTypingPulse({
          fromPhoneE164: endpointAndActor.senderAddress!,
          chatId,
        });
      }
    }

    try {
    const result = await step.run("run-provider-agent", async () => {
      return runProviderAgent(ctx, data.composedBody, {
        inboxContext: data.inboxContext,
        meter: event.id ? { runId: `delegate:${event.id}`, source: "inbox_delegate" } : undefined,
      });
    });

    if (!result.text) {
      if (data.taskId) {
        await step.run("record-silent-reply", async () => {
          await recordTaskEvent({
            tenantId: data.tenantId,
            taskId: data.taskId!,
            kind: "village_reply",
            body: "Village completed the request without a reply.",
            delegateId: data.delegateId,
          });
        });
      }

      await step.run("auto-resolve-task", async () => {
        await autoResolveInboxTasksOnCompletion({
          tenantId: data.tenantId,
          referencedConversationId: data.referencedConversationId ?? null,
          subjectActorId: data.customerActorId ?? null,
          preferredTaskId: data.taskId ?? null,
          toolCalls: result.toolCalls,
          source: "inbox_delegate",
        });
      });

      return { ok: true, silent: true };
    }

    const replyText = stripEmDashes(result.text);

    // Deliver the reply to the provider's actual SMS thread. Without this the
    // agent's answer only lands in a DB row the provider never sees, and the
    // delegate flow looks like it silently did nothing.
    const sendResult = await step.run("deliver-reply-sms", async () => {
      if (isEvalMode()) {
        return {
          status: "accepted" as const,
          messageSid: `eval-delegate-reply:${data.delegateId}`,
        };
      }
      return blooioAdapter.send({
        fromPhoneE164: endpointAndActor.senderAddress!,
        toPhoneE164: endpointAndActor.providerActor!.phoneE164!,
        body: replyText,
      });
    });

    if (sendResult.status !== "accepted") {
      logger.warn("inbox_delegate.reply_sms_failed", {
        delegateId: data.delegateId,
        tenantId: data.tenantId,
        error: "error" in sendResult ? sendResult.error : undefined,
      });
    }

    await step.run("persist-outbound", async () => {
      const persisted = await prisma.message.create({
        data: {
          conversationId: providerThread.id,
          channel: "sms",
          direction: "outbound",
          authorActorId: null,
          status: sendResult.status === "accepted" ? "sent" : "failed",
          body: replyText,
          blooioMessageSid:
            sendResult.messageSid || `inbox-delegate-reply:${data.delegateId}`,
          errorReason:
            "error" in sendResult ? (sendResult.error ?? null) : null,
          toolCalls: result.toolCalls as unknown as never,
        },
        select: { id: true },
      });

      if (sendResult.status === "accepted" && sendResult.messageSid) {
        await prisma.transportLedger.create({
          data: {
            tenantId: data.tenantId,
            messageId: persisted.id,
            channel: "sms",
            direction: "outbound",
            provider: "blooio",
            costMicros: BigInt(0),
            externalId: sendResult.messageSid,
          },
        });
      }
    });

    await step.run("touch-provider-thread", async () => {
      await prisma.conversation.update({
        where: { id: providerThread.id },
        data: {
          lastInboundAt: now,
          lastOutboundAt: new Date(),
        },
      });
    });

    await step.run("record-reply-events", async () => {
      if (data.taskId) {
        await recordTaskEvent({
          tenantId: data.tenantId,
          taskId: data.taskId,
          kind: sendResult.status === "accepted" ? "village_reply" : "village_error",
          body:
            sendResult.status === "accepted"
              ? replyText
              : `${replyText}\n\n(Reply could not be delivered by text.)`,
          delegateId: data.delegateId,
          metadata: { smsStatus: sendResult.status },
        });
      }

      // Mirror into the shared spine so agents on the customer thread see it.
      if (data.referencedConversationId) {
        await mirrorDelegateConversationEvent({
          tenantId: data.tenantId,
          conversationId: data.referencedConversationId,
          customerActorId: data.customerActorId ?? null,
          summary: `Village replied to provider delegation: ${clipEventSummary(replyText)}`,
          delegateId: data.delegateId,
          taskId: data.taskId ?? null,
        });
      }

      await inngest.send({
        name: "comms/commitments.extract",
        data: {
          tenantId: data.tenantId,
          conversationId: data.referencedConversationId ?? data.providerThreadId,
          actorId: data.providerActorId,
          customerActorId: data.customerActorId ?? null,
          madeBy: "village",
          outboundText: replyText,
          mode: "provider_dm",
          channel: "sms",
        },
      });

      await autoResolveInboxTasksOnCompletion({
        tenantId: data.tenantId,
        referencedConversationId: data.referencedConversationId ?? null,
        subjectActorId: data.customerActorId ?? null,
        preferredTaskId: data.taskId ?? null,
        toolCalls: result.toolCalls,
        source: "inbox_delegate",
      });
    });

    return { ok: true, delegateId: data.delegateId };
    } finally {
      stopTyping?.();
    }
  },
);
