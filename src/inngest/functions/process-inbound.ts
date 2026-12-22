// processInboundSms: durable Inngest function that handles one inbound SMS.
//
// Hot path (homeowner_dm, provider_dm, customer_group): ONE step,
// `inbound-turn`, runs dedupe → resolveContext → provider link → persist
// inbound → first-session script or agent → send (inbound-turn.ts). Every
// step boundary is an Inngest → Vercel round trip plus a body replay, so
// nothing else sits in front of the first bubble. Bookkeeping (finalizeTurn:
// timestamps, task sync, memory/commitment extracts) runs in later steps.
//
// Homeowner turns that ran a hard-write tool send in their own `send-reply`
// step so the write is never re-run by a send retry. STOP/START keep their
// own steps (they act before the resolver). crew_dm, team_group, parent_dm
// and the NEW!!! reset continue on the per-step path below.

import { inngest } from "@/lib/inngest";
import { createAgentTapbackSender } from "@/lib/presence/tapback";
import { prisma } from "@/lib/prisma";
import { blooioAdapter } from "@/lib/channels/blooio/adapter";
import {
  blooioChatIdFromInbound,
  blooioMarkAsRead,
} from "@/lib/channels/blooio/client";
import {
  notifyVillage,
  shouldPushInboundToProvider,
} from "@/lib/provider/notify-village";
import { groupConversationSid } from "@/lib/channels/conversation-sid";
import { logger } from "@/lib/logger";
import { inboundReplyMaySend } from "@/lib/messaging/gate-customer-send";
import { isAutomatedInboundSms } from "@/lib/inbound/automated-sms";
import { inboundTurnClass, isFastTalkMode } from "@/lib/inbound/turn-class";
import { finalizeTurn } from "@/lib/agents/finalize-turn";
import type { Ctx } from "@/lib/resolver";
import {
  bodyWithAttachmentMarkers,
  generateInboundReply,
  persistInboundSmsMessage,
  persistOutboundSmsMessage,
  type OutboundSmsRecord,
} from "@/inngest/functions/inbound-reply";
import { createReplySender } from "@/inngest/functions/inbound-reply-sender";
import {
  buildSingleReply,
  endSilentTurn,
  isResetCommand,
  runInboundTurn,
  type InboundTurnEvent,
} from "@/inngest/functions/inbound-turn";
import {
  createTypingControl,
  type TypingControl,
} from "@/inngest/functions/inbound-typing";
import { createInboxTask } from "@/lib/inbox/create-inbox-task";
import { reopenInboxTask } from "@/lib/inbox/task-lifecycle";
import {
  matchOptOutKeyword,
  matchOptInKeyword,
  isSmsSuppressed,
  suppressSms,
  allowSms,
  lookupActorKindByPhone,
  isCustomerLikeActorKind,
} from "@/lib/suppression/sms";
import { notifyProvider } from "@/lib/delivery/notify-provider";
import { formatActorDisplayName } from "@/lib/inbox/actor-display";
import { attachInboundCrewPhotos } from "@/lib/crew/attach-inbound-photos";
import type { ClockInReplyResult } from "@/lib/crew/handle-clock-in-reply";
import type {
  AgentLoopResult,
  SerializedToolCall,
} from "@/agents/shared/run-loop";

// TCPA compliance confirmations. These are legally expected and are exempt
// from the suppression they acknowledge (we always send exactly one via
// bypassSuppression on the adapter).
const OPT_OUT_CONFIRMATION =
  "You've been unsubscribed from Village texts. Reply START to opt back in.";
const OPT_IN_CONFIRMATION = "You're opted back in to Village texts.";

type StepTools = {
  run: <T>(name: string, fn: () => Promise<T>) => Promise<T>;
};

export const processInboundSms = inngest.createFunction(
  {
    id: "process-inbound-sms",
    // Serialize messages from the same sender so the resolver never races
    // against itself for the same conversation.
    concurrency: [{ key: "event.data.from", limit: 1 }],
    retries: 3,
  },
  { event: "comms/inbound.sms" },
  async ({ event, step, attempt }) => {
    // ── 1. SMS opt-out / opt-in (TCPA STOP handling) ─────────────────────────
    // Runs before resolveContext on purpose: the sender is already identified by
    // phone number from the webhook, and the resolver drops suppressed senders,
    // so an opt-in ("START") from an already-suppressed number would never reach
    // us if we deferred this until after resolution. Handling it here keeps both
    // STOP and START working regardless of suppression state. SMS suppression is
    // global (shared Blooio number). See src/lib/suppression/sms.ts.
    const senderPhone = event.data.from;
    // A group follow-up re-queues already-persisted texts; STOP/START were
    // handled when each of them first arrived.
    const isFollowUp = (event.data as { followUp?: boolean }).followUp === true;
    const optOutKeyword = isFollowUp
      ? null
      : matchOptOutKeyword(event.data.body ?? "");
    const optInKeyword =
      isFollowUp || optOutKeyword
        ? null
        : matchOptInKeyword(event.data.body ?? "");

    if (optOutKeyword || optInKeyword) {
      // Keyword turns act before the resolver, so they keep their own dedupe.
      const allSids = [
        event.data.messageSid,
        ...((event.data as { coalescedSids?: string[] }).coalescedSids ?? []),
      ];
      const existing = await step.run("dedupe-check", async () => {
        return prisma.message.findFirst({
          where: { blooioMessageSid: { in: allSids } },
          select: { id: true },
        });
      });
      if (existing) {
        logger.info("inbound.duplicate_dropped", {
          messageSid: event.data.messageSid,
        });
        return { duplicate: true };
      }
    }

    if (optOutKeyword) {
      // Actor-kind scoping: every kind gets suppressSms on the
      // phone (stops Village texts TO them). Group silence is derived from
      // customer actors only, so provider/crew/parent STOP never cascades into
      // customer groups. Kind lookup is NOT the resolver: phone to kind only.
      const actorKind = await step.run("sms-opt-out-actor-kind", async () => {
        return lookupActorKindByPhone(senderPhone);
      });

      await step.run("sms-opt-out", async () => {
        await suppressSms(senderPhone);
        logger.info("inbound.sms_opt_out", {
          from: senderPhone,
          keyword: optOutKeyword,
          actorKind: actorKind ?? "unknown",
        });
      });

      // Compliance confirmation: 1:1 to the opting-out member only. Must bypass
      // the adapter suppression gate (we just wrote the row).
      await step.run("send-opt-out-confirmation", async () => {
        return blooioAdapter.send({
          fromPhoneE164: event.data.to,
          toPhoneE164: senderPhone,
          body: OPT_OUT_CONFIRMATION,
          bypassSuppression: true,
        });
      });

      // 17.5: when a customer/unknown opts out from a group, tell the provider
      // out-of-band. Never post into the group (that would text the suppressed
      // member). Provider/crew/parent STOP does not notify.
      const isGroup = (event.data as { isGroup?: boolean }).isGroup ?? false;
      const groupId =
        (event.data as { groupId?: string | null }).groupId ?? null;
      if (isGroup && groupId && isCustomerLikeActorKind(actorKind)) {
        await step.run("notify-provider-customer-opt-out", async () => {
          const conv = await prisma.conversation.findFirst({
            where: { blooioSid: groupConversationSid(groupId) },
            select: {
              id: true,
              tenantId: true,
              participants: {
                where: { removedAt: null },
                select: {
                  actor: {
                    select: {
                      kind: true,
                      phoneE164: true,
                      firstName: true,
                      lastName: true,
                      email: true,
                    },
                  },
                },
              },
            },
          });
          if (!conv) return { notified: false as const };

          const customerActor =
            conv.participants.find(
              (p) =>
                p.actor.kind === "homeowner" &&
                p.actor.phoneE164 === senderPhone,
            )?.actor ??
            conv.participants.find((p) => p.actor.kind === "homeowner")?.actor;

          const customerName = customerActor
            ? formatActorDisplayName(customerActor).displayName
            : "A customer";

          const result = await notifyProvider({
            tenantId: conv.tenantId,
            sourceConversationId: conv.id,
            message:
              `${customerName} opted out of Village texts. I've gone quiet in your ` +
              `group with them. You can still message them there directly.`,
          });
          return { notified: result.ok };
        });
      }

      return { optOut: true };
    }

    if (optInKeyword) {
      // START / UNSTOP are explicit opt-in commands. "YES" is only an opt-in
      // when the sender is currently suppressed. Otherwise it's a normal reply
      // that should fall through to the agent.
      const treatAsOptIn =
        optInKeyword !== "YES" || (await isSmsSuppressed(senderPhone));

      if (treatAsOptIn) {
        const reenabled = await step.run("sms-opt-in", async () => {
          const count = await allowSms(senderPhone);
          logger.info("inbound.sms_opt_in", {
            from: senderPhone,
            keyword: optInKeyword,
            reenabled: count,
          });
          return count;
        });
        // Only confirm when we actually re-enabled a suppressed number, so a
        // stray "START" from a never-suppressed sender doesn't get a reply.
        if (reenabled > 0) {
          await step.run("send-opt-in-confirmation", async () => {
            return blooioAdapter.send({
              fromPhoneE164: event.data.to,
              toPhoneE164: senderPhone,
              body: OPT_IN_CONFIRMATION,
              bypassSuppression: true,
            });
          });
          return { optIn: true };
        }
        // Nothing to re-enable → fall through to normal processing.
      }
    }

    const turnEvent = event.data as InboundTurnEvent;
    const typingChatId = blooioChatIdFromInbound({
      from: turnEvent.from,
      isGroup: turnEvent.isGroup,
      groupId: turnEvent.groupId,
    });
    const typing = createTypingControl({
      fromPhoneE164: turnEvent.to,
      chatId: typingChatId,
    });

    try {
      // ── 2. Hot step: everything up to and including the first send ───────
      const turn = await step.run("inbound-turn", () =>
        runInboundTurn({
          event: turnEvent,
          attempt: attempt ?? 0,
          typing,
          chatId: typingChatId,
        }),
      );

      switch (turn.kind) {
        case "duplicate":
          return { duplicate: true };
        case "dropped":
          return { dropped: true };
        case "provider_link_question":
          return { providerLinkDisambiguation: true };
        case "silent":
          return {
            silent: true as const,
            ...(turn.reason ? { reason: turn.reason } : {}),
          };
        case "review":
          return { reviewAck: true, bounced: turn.bounced };
        case "deferred":
          return await runPerStepTurn({
            ctx: turn.ctx as Ctx,
            event: turnEvent,
            step: step as unknown as StepTools,
            typing,
            chatId: typingChatId,
          });
        default:
          break;
      }

      let delivered: {
        outboundId: string | null;
        sentMessageSid: string | null;
        replyBody: string | null;
        toolCalls: SerializedToolCall[];
        pendingOutbound: OutboundSmsRecord[];
      };
      if (turn.kind === "send_pending") {
        // Write turn: generation is memoized; only the send can retry.
        const reply = turn.reply as {
          body: string;
          keepLinkInline: boolean;
          toolCalls: SerializedToolCall[];
        };
        const sent = await step.run("send-reply", async () => {
          const sender = createReplySender({
            ctx: turn.ctx as Ctx,
            event: turnEvent,
            typing,
          });
          const result = await sender.deliver({
            body: reply.body,
            keepLinkInline: reply.keepLinkInline,
            toolCalls: reply.toolCalls,
            idempotencyKey: `inbound-reply:${turnEvent.messageSid}`,
          });
          return {
            outboundId: sender.state.lastOutboundId,
            sentMessageSid: result.messageSid,
            pendingOutbound: sender.state.pendingOutbound,
          };
        });
        delivered = {
          ...sent,
          replyBody: reply.body,
          toolCalls: reply.toolCalls,
          pendingOutbound: sent.pendingOutbound as OutboundSmsRecord[],
        };
      } else {
        delivered = {
          outboundId: turn.outboundId,
          sentMessageSid: turn.sentMessageSid,
          replyBody: turn.replyBody,
          toolCalls: turn.toolCalls as SerializedToolCall[],
          pendingOutbound: turn.pendingOutbound as OutboundSmsRecord[],
        };
      }
      // The reply cleared the bubble on the phone.
      typing.stopTyping({ replied: true });

      // ── 3. After the send: bookkeeping only ──────────────────────────────
      const outboundId = await persistDeferredOutbound(
        step as unknown as StepTools,
        delivered.pendingOutbound,
        delivered.outboundId,
      );
      const ctx = turn.ctx as Ctx;
      await finalizeTurn({
        conversationId: ctx.conversationId,
        tenantId: ctx.tenantId,
        mode: ctx.mode,
        channel: "sms",
        actorId: ctx.actorId,
        role: ctx.role,
        participants: ctx.participants,
        inboundBody: turn.cleanBody,
        replyBody: delivered.replyBody,
        inboundMessageId: turn.inboundId,
        outboundMessageId: outboundId,
        toolCalls: delivered.toolCalls,
        inboundMessageSid: turnEvent.messageSid,
        lastInboundAt: new Date(turnEvent.receivedAt),
        step,
      });

      return { ok: true, sentMessageSid: delivered.sentMessageSid };
    } finally {
      typing.stopTyping();
    }
  },
);

/** Outbound rows whose in-step write failed after the send went out. */
async function persistDeferredOutbound(
  step: StepTools,
  pending: OutboundSmsRecord[],
  outboundId: string | null,
): Promise<string | null> {
  if (pending.length === 0) return outboundId;
  const lastId = await step.run("persist-outbound", async () => {
    let id: string | null = null;
    for (const record of pending) {
      id = (await persistOutboundSmsMessage(record)).id;
    }
    return id;
  });
  return lastId ?? outboundId;
}

/**
 * Per-step path: crew_dm, team_group, parent_dm and the NEW!!! reset. These
 * keep durable checkpoints between persist, scripts, generate and send.
 */
async function runPerStepTurn(opts: {
  ctx: Ctx;
  event: InboundTurnEvent;
  step: StepTools;
  typing: TypingControl;
  chatId: string;
}): Promise<Record<string, unknown>> {
  const { ctx, event, step, typing } = opts;

  // ── "NEW!!!" reset command ─────────────────────────────────────────────
  // Wipes the current conversation so the next message starts a fresh
  // context. Dev/test escape hatch. Do not advertise to end users.
  if (isResetCommand(event.body)) {
    await step.run("reset-conversation", async () => {
      const cid = ctx.conversationId;
      await prisma.usageLedger.deleteMany({ where: { conversationId: cid } });
      await prisma.conversationContext.deleteMany({
        where: { conversationId: cid },
      });
      const msgIds = await prisma.message.findMany({
        where: { conversationId: cid },
        select: { id: true },
      });
      const ids = msgIds.map((m) => m.id);
      if (ids.length > 0) {
        await prisma.messageAttachment.deleteMany({
          where: { messageId: { in: ids } },
        });
        await prisma.transportLedger.deleteMany({
          where: { messageId: { in: ids } },
        });
      }
      await prisma.message.deleteMany({ where: { conversationId: cid } });
      await prisma.conversationParticipant.deleteMany({
        where: { conversationId: cid },
      });
      // relationMode = "prisma" enforces these in the client: any child row
      // left behind makes the conversation delete throw (P2014), which is how
      // NEW!!! once failed in production.
      await prisma.conversationEvent.deleteMany({
        where: { conversationId: cid },
      });
      await prisma.conversationNeed.deleteMany({
        where: { conversationId: cid },
      });
      await prisma.outboundQueueItem.deleteMany({
        where: { conversationId: cid },
      });
      await prisma.conversation.delete({ where: { id: cid } });
      logger.info("inbound.conversation_reset", {
        conversationId: cid,
        from: event.from,
      });
    });
    // Reply via the adapter so the sender knows it worked, then stop.
    await step.run("send-reset-ack", async () => {
      if (
        !(await inboundReplyMaySend({
          tenantId: ctx.tenantId,
          messageType: "conversationResetAck",
          phone: event.from,
        }))
      ) {
        return { status: "blocked" as const };
      }
      return blooioAdapter.send({
        fromPhoneE164: event.to,
        toPhoneE164: event.from,
        body: "Conversation reset. Send your next message to start fresh.",
      });
    });
    return { reset: true };
  }

  const cleanBody = event.body ?? "";

  const inboundMsg = await step.run("persist-inbound", async () => {
    return persistInboundSmsMessage({
      conversationId: ctx.conversationId,
      actorId: ctx.actorId,
      messageSid: event.messageSid,
      cleanBody,
      attachmentUrls: event.attachmentUrls ?? [],
    });
  });

  // Clock-in SCRIPT: after persist (needs conversationId), before generate.
  // If it returns a reply, send that SCRIPT and skip the agent.
  let clockInResult: ClockInReplyResult | null = null;
  if (ctx.mode === "crew_dm" || ctx.mode === "team_group") {
    clockInResult = await step.run("clock-in-script", async () => {
      const { handleCrewClockInReply } =
        await import("@/lib/crew/handle-clock-in-reply");
      return handleCrewClockInReply(
        ctx,
        cleanBody,
        event.from,
        event.messageSid,
      );
    });
  }

  logger.info("inbound.handled", {
    conversationId: ctx.conversationId,
    mode: ctx.mode,
    class: inboundTurnClass(ctx.mode, Boolean(clockInResult)),
  });

  const runMarkRead = () =>
    blooioMarkAsRead({ fromPhoneE164: event.to, chatId: opts.chatId });
  const runNotifyPush = async () => {
    if (!shouldPushInboundToProvider(ctx.mode, ctx.tenantId)) return;
    const senderName =
      ctx.participants.find((p) => p.actorId === ctx.actorId)?.name?.trim() ||
      "Customer";
    const preview = cleanBody.replace(/\s+/g, " ").trim().slice(0, 140);
    await notifyVillage({
      tenantId: ctx.tenantId,
      type: "message_received",
      title: "New message",
      body: preview
        ? `${senderName}: ${preview}`
        : `${senderName} sent a message.`,
      data: {
        conversation_id: ctx.conversationId,
        deepLink: `/inbox?thread=${ctx.conversationId}`,
      },
    });
  };
  const runAttachCrewPhotos = async () => {
    if (
      (ctx.mode !== "crew_dm" && ctx.mode !== "team_group") ||
      inboundMsg.attachmentMeta.length === 0
    ) {
      return;
    }
    return attachInboundCrewPhotos({
      tenantId: ctx.tenantId,
      actorId: ctx.actorId,
      conversationId: ctx.conversationId,
      mode: ctx.mode,
      role: ctx.role,
      attachments: inboundMsg.attachmentMeta,
    });
  };

  if (clockInResult || isFastTalkMode(ctx.mode)) {
    // Prep is one step so it is not re-run on every replay.
    await step.run("prepare-turn", async () => {
      await runMarkRead();
      await runNotifyPush();
      await runAttachCrewPhotos();
    });
  } else {
    // parent_dm (and leftover modes): keep per-step checkpoints.
    await step.run("mark-inbound-read", async () => {
      await runMarkRead();
    });
    if (shouldPushInboundToProvider(ctx.mode, ctx.tenantId)) {
      await step.run("notify-provider-push", async () => {
        await runNotifyPush();
      });
    }
  }

  // STOP/START already ran before resolve. A clock-in SCRIPT already has a
  // reply; anything else from an automated sender stays unanswered.
  if (!clockInResult && isAutomatedInboundSms(cleanBody)) {
    logger.info("inbound.automated_sms_dropped", {
      conversationId: ctx.conversationId,
      mode: ctx.mode,
      from: event.from,
    });
    endSilentTurn({
      conversationId: ctx.conversationId,
      typing,
      reason: "automated_inbound_sms",
      latency: { mode: ctx.mode, event },
    });
    return { silent: true, reason: "automated_inbound_sms" };
  }

  const agentResult: AgentLoopResult | ClockInReplyResult =
    clockInResult ??
    (await step.run("generate-reply", () =>
      typing.withTypingPulse(() =>
        generateInboundReply({
          ctx,
          event,
          bodyWithMarkers: bodyWithAttachmentMarkers(
            cleanBody,
            inboundMsg.attachmentMeta,
          ),
          cleanBody,
          onTapback: createAgentTapbackSender({
            conversationId: ctx.conversationId,
            mode: ctx.mode,
            isGroup: event.isGroup,
            protocol: event.protocol,
            fromPhoneE164: event.to,
            chatId: opts.chatId,
            inboundMessageSid: event.messageSid,
          }),
        }),
      ),
    ));

  const reply = await buildSingleReply(
    agentResult as { text: string | null; toolCalls: SerializedToolCall[] },
  );
  if (!reply) {
    // No step follows this exit, so it runs once per turn.
    endSilentTurn({
      conversationId: ctx.conversationId,
      typing,
      latency: { mode: ctx.mode, event },
    });
    return { silent: true };
  }

  const sent = await step.run("send-reply", async () => {
    const sender = createReplySender({ ctx, event, typing });
    const result = await sender.deliver({
      body: reply.body,
      keepLinkInline: reply.keepLinkInline,
      toolCalls: reply.toolCalls,
      idempotencyKey: `inbound-reply:${event.messageSid}`,
    });
    return {
      outboundId: sender.state.lastOutboundId,
      sentMessageSid: result.messageSid,
      pendingOutbound: sender.state.pendingOutbound,
    };
  });
  typing.stopTyping({ replied: true });

  const outboundId = await persistDeferredOutbound(
    step,
    sent.pendingOutbound,
    sent.outboundId,
  );

  // ── Continuity spine (timestamps, task sync, commitments, memory) ───────
  await finalizeTurn({
    conversationId: ctx.conversationId,
    tenantId: ctx.tenantId,
    mode: ctx.mode,
    channel: "sms",
    actorId: ctx.actorId,
    role: ctx.role,
    participants: ctx.participants,
    inboundBody: cleanBody,
    replyBody: reply.body,
    inboundMessageId: inboundMsg.id,
    outboundMessageId: outboundId,
    toolCalls: reply.toolCalls,
    inboundMessageSid: event.messageSid,
    lastInboundAt: new Date(event.receivedAt),
    step,
  });

  // ── Crew attention inbox task (every non-empty crew reply) ──────────────
  // Mode-specific; kept outside finalizeTurn. Bumps an existing open
  // crew_attention task via createInboxTask when one already exists.
  // Handled clock-in replies are not generic crew_attention.
  const clockInHandled =
    clockInResult !== null &&
    clockInResult.handled === true &&
    typeof clockInResult.outcome === "string";

  if (ctx.mode === "crew_dm" && ctx.tenantId && !clockInHandled) {
    const crewText = cleanBody.trim();
    if (crewText) {
      await step.run("create-crew-attention-task", async () => {
        await reopenInboxTask({
          tenantId: ctx.tenantId,
          kind: "crew_attention",
          subjectActorId: ctx.actorId,
          referencedConversationId: ctx.conversationId,
          reason: "crew_issue",
          title: crewText.slice(0, 200),
          preview: crewText.slice(0, 500),
        });
        await createInboxTask({
          tenantId: ctx.tenantId,
          kind: "crew_attention",
          title: crewText.slice(0, 200),
          preview: crewText.slice(0, 500),
          subjectActorId: ctx.actorId,
          referencedConversationId: ctx.conversationId,
        });
      });
    }
  }

  return { ok: true, sentMessageSid: sent.sentMessageSid };
}
