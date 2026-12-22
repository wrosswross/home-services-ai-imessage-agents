// Talk turns (provider_dm, customer_group): the agent streams bubbles out
// mid-turn through onThreadSend. Group turns hold a single-flight lock and
// fold later inbounds into follow-up passes.

import { stripEmDashes } from "@/agents/shared/strip-em-dashes";
import type { AgentLoopResult, SerializedToolCall, TapbackFn } from "@/agents/shared/run-loop";
import {
  acquireGroupTurnLock,
  findUnansweredGroupInboundsSince,
  releaseGroupTurnLock,
  type UnansweredGroupInbound,
} from "@/lib/group/turn-lock";
import { inboundTurnClassAfterTools } from "@/lib/inbound/turn-class";
import { inngest } from "@/lib/inngest";
import { logger } from "@/lib/logger";
import { prisma } from "@/lib/prisma";
import type { Ctx } from "@/lib/resolver";
import {
  generateInboundReply,
  type InboundSmsEventData,
} from "@/inngest/functions/inbound-reply";
import type { ReplySender } from "@/inngest/functions/inbound-reply-sender";

/** Fold-in passes after a group turn send. Cap so a busy group cannot loop. */
const MAX_GROUP_FOLLOW_UPS = 2;

export type TalkTurnOutcome =
  | { kind: "silent"; reason?: string }
  | {
      kind: "sent";
      replyBody: string | null;
      toolCalls: SerializedToolCall[];
    };

const applyReplyCleanup = async (
  ctx: Ctx,
  result: AgentLoopResult | null | undefined,
): Promise<string | null> => {
  const text = result?.text ? stripEmDashes(result.text) : null;
  if (text || !result?.toolCalls?.length) return text;
  // A draft with no reply text still owes the provider its Link, asked in
  // their language.
  const { deferredDocumentPreviewUrls } = await import("@/lib/delivery/sms-link-preview");
  if (deferredDocumentPreviewUrls(result.toolCalls).length === 0) return null;
  const { documentPreviewQuestion } = await import(
    "@/lib/delivery/document-preview-question"
  );
  return documentPreviewQuestion(ctx);
};

export async function runTalkTurn(opts: {
  ctx: Ctx;
  event: InboundSmsEventData;
  cleanBody: string;
  bodyWithMarkers: string;
  sender: ReplySender;
  /** Group follow-up run: the folded inbound row it answers. */
  followUpOf?: { createdAt: Date } | null;
  /** 1:1 iMessage only: send a tapback the agent asks for (policy permitting). */
  onTapback?: TapbackFn;
}): Promise<TalkTurnOutcome> {
  const { ctx, event, cleanBody, bodyWithMarkers, sender } = opts;
  const { state } = sender;

  // In a group with the owner, decide before the model whether
  // Vinny speaks at all (addressed, a customer question left unanswered,
  // mute commands, owner money asks routed to their own thread).
  if (ctx.mode === "customer_group") {
    const { applyGroupReplyPolicy } = await import("@/lib/group/group-reply-policy");
    const policy = await applyGroupReplyPolicy({
      ctx,
      event,
      text: cleanBody,
      inboundAt: event.receivedAt ? new Date(event.receivedAt) : new Date(),
    }).catch((err: unknown) => {
      // Fail open: a policy error falls back to the agent's own judgment.
      logger.error("group_policy.failed", {
        conversationId: ctx.conversationId,
        err: err instanceof Error ? err.message : String(err),
      });
      return { proceed: true as const, reason: "policy_error" };
    });
    if (!policy.proceed) {
      if ("ack" in policy && policy.ack) {
        await sender.sendTalkBubble(policy.ack, []);
        return { kind: "sent", replyBody: policy.ack, toolCalls: [] };
      }
      return { kind: "silent", reason: policy.reason };
    }
  }

  const isGroupTurn = ctx.mode === "customer_group" || ctx.mode === "team_group";
  let groupLockToken: string | null = null;
  if (isGroupTurn) {
    const lock = await acquireGroupTurnLock(ctx.conversationId);
    if (!lock.acquired) {
      logger.info("group_turn.folded", {
        conversationId: ctx.conversationId,
        messageSid: event.messageSid,
      });
      return { kind: "silent", reason: "folded_into_inflight_turn" };
    }
    groupLockToken = lock.token;
  }

  // Snapshot just before generate so inbounds persisted by folded runs
  // (createdAt after this instant) are visible to the follow-up pass.
  let snapshotIso = new Date().toISOString();
  try {
    if (opts.followUpOf && (await answeredSince(ctx.conversationId, opts.followUpOf.createdAt))) {
      // The folded sender's own run took the lock after the holder let go.
      return { kind: "silent", reason: "follow_up_already_answered" };
    }
    const agentResult = await generateInboundReply({
      ctx,
      event,
      bodyWithMarkers,
      cleanBody,
      onThreadSend: (text, toolCalls) => sender.sendTalkBubble(text, toolCalls ?? []),
      onTapback: opts.onTapback,
    });

    const replyBody = await applyReplyCleanup(ctx, agentResult);

    logger.info("inbound.handled", {
      conversationId: ctx.conversationId,
      mode: ctx.mode,
      class: inboundTurnClassAfterTools(
        ctx.mode,
        false,
        (agentResult?.toolCalls ?? []).map((tc) => tc.name),
      ),
    });

    if (agentResult?.threadSent) {
      // Every bubble already carries the draft Links known when it went out
      // (all of them, not just the newest). Only a draft that ran after the
      // model's last bubble is left, and it still owes the provider its Link.
      const { deferredDocumentPreviewUrls, draftSendQueued } = await import(
        "@/lib/delivery/sms-link-preview"
      );
      const turnToolCalls = agentResult.toolCalls ?? [];
      if (
        !draftSendQueued(turnToolCalls) &&
        deferredDocumentPreviewUrls(turnToolCalls).some(
          (url) => !state.attachedPreviewUrls.has(url),
        )
      ) {
        const { documentPreviewQuestion } = await import(
          "@/lib/delivery/document-preview-question"
        );
        await sender.sendTalkBubble(await documentPreviewQuestion(ctx), turnToolCalls);
      }
      await attachTurnToolCalls(state.lastOutboundId, agentResult.toolCalls);
    } else if (replyBody) {
      await sender.sendTalkBubble(replyBody, agentResult?.toolCalls ?? []);
    }

    let turnReplyBody: string | null =
      replyBody || (agentResult?.threadSent ? agentResult.text : null);
    let turnToolCalls = agentResult?.toolCalls ?? [];

    if (isGroupTurn) {
      for (let followUp = 0; followUp < MAX_GROUP_FOLLOW_UPS; followUp += 1) {
        const arrived = await findUnansweredGroupInboundsSince(
          ctx.conversationId,
          snapshotIso,
        );
        if (arrived.length === 0) break;

        snapshotIso = new Date().toISOString();
        // Folded messages get the same group policy as any other:
        // chatter between the owner and the customer is not for Vinny.
        const unanswered = await filterFoldedForPolicy(ctx, arrived);
        if (unanswered.length === 0) continue;
        const lastFolded = unanswered[unanswered.length - 1]!;
        const lastFoldedSid = lastFolded.blooioMessageSid ?? lastFolded.id;
        const followBody = unanswered
          .map((row) => row.body.trim())
          .filter((part) => part.length > 0)
          .join("\n");

        let followUpSent = false;
        const sendFollowUpBubble = async (
          text: string,
          toolCalls: SerializedToolCall[],
        ) => {
          if (followUpSent) return;
          followUpSent = true;
          await sender.sendTalkBubble(
            text,
            toolCalls,
            `group-turn-followup:${lastFoldedSid}`,
          );
        };

        const followResult = await generateInboundReply({
          ctx,
          event: { ...event, body: followBody, messageSid: lastFoldedSid },
          bodyWithMarkers: followBody,
          cleanBody: followBody,
          onThreadSend: (text, toolCalls) => sendFollowUpBubble(text, toolCalls ?? []),
        });

        const followReply = await applyReplyCleanup(ctx, followResult);
        if (followResult?.threadSent) {
          await attachTurnToolCalls(state.lastOutboundId, followResult.toolCalls);
        } else if (followReply) {
          await sendFollowUpBubble(followReply, followResult?.toolCalls ?? []);
        }
        turnReplyBody = followReply || followResult?.text || turnReplyBody;
        turnToolCalls = followResult?.toolCalls ?? turnToolCalls;
      }
    }

    // Nothing reached the transport (no text, SILENT, or gated): silent turn.
    if (state.sentCount === 0) return { kind: "silent" };
    return {
      kind: "sent",
      replyBody: turnReplyBody || agentResult?.text || replyBody,
      toolCalls: turnToolCalls,
    };
  } finally {
    if (groupLockToken) {
      await releaseGroupTurnLock(ctx.conversationId, groupLockToken);
      await requeueFoldedAfterRelease(ctx, event, snapshotIso);
    }
  }
}

async function filterFoldedForPolicy<T extends UnansweredGroupInbound>(ctx: Ctx, rows: T[]): Promise<T[]> {
  if (ctx.mode !== "customer_group") return rows;
  const { groupRowsNeedingReply } = await import("@/lib/group/group-reply-policy");
  return groupRowsNeedingReply(ctx, rows).catch((err: unknown) => {
    // Fail open, as the per-message policy does.
    logger.error("group_policy.fold_filter_failed", {
      conversationId: ctx.conversationId,
      err: err instanceof Error ? err.message : String(err),
    });
    return rows;
  });
}

async function answeredSince(conversationId: string, since: Date): Promise<boolean> {
  const outbound = await prisma.message.findFirst({
    where: { conversationId, direction: "outbound", createdAt: { gt: since } },
    select: { id: true },
  });
  return outbound !== null;
}

/**
 * Fold-drop race: an inbound that folded after the holder's last check (or
 * past MAX_GROUP_FOLLOW_UPS) had nobody left to answer it. Look once more
 * after the lock is released and hand the leftovers to a fresh run, which
 * takes the lock like any other turn (or folds into whoever has it now).
 * Never throws: the reply is already out.
 */
async function requeueFoldedAfterRelease(
  ctx: Ctx,
  event: InboundSmsEventData,
  snapshotIso: string,
): Promise<void> {
  try {
    const missed = await filterFoldedForPolicy(
      ctx,
      await findUnansweredGroupInboundsSince(ctx.conversationId, snapshotIso),
    );
    if (missed.length === 0) return;
    const last = missed[missed.length - 1]!;
    if (!last.blooioMessageSid) return;
    const author = await prisma.message.findUnique({
      where: { id: last.id },
      select: { authorActor: { select: { phoneE164: true } } },
    });
    const from = author?.authorActor?.phoneE164;
    if (!from) return;
    await inngest.send({
      // One follow-up per folded message, however many holders notice it.
      id: `group-followup:${last.blooioMessageSid}`,
      name: "comms/inbound.sms",
      data: {
        messageSid: last.blooioMessageSid,
        from,
        to: event.to,
        body: missed.map((row) => row.body.trim()).filter(Boolean).join("\n"),
        attachmentUrls: [],
        isGroup: event.isGroup ?? true,
        groupId: event.groupId ?? null,
        participants: event.participants ?? [],
        receivedAt: new Date(last.createdAt).toISOString(),
        followUp: true,
        // Already filtered message by message; judging the joined text by
        // its last author would misread a customer question as the owner's.
        policyCleared: ctx.mode === "customer_group",
      },
    });
    logger.info("group_turn.follow_up_requeued", {
      conversationId: ctx.conversationId,
      messageSid: last.blooioMessageSid,
      count: missed.length,
    });
  } catch (err) {
    logger.error("group_turn.follow_up_requeue_failed", {
      conversationId: ctx.conversationId,
      err: err instanceof Error ? err.message : String(err),
    });
  }
}

/** Tool calls finish after the last thread bubble; store them on it. */
async function attachTurnToolCalls(
  outboundId: string | null,
  toolCalls: SerializedToolCall[] | undefined,
): Promise<void> {
  if (!outboundId || !toolCalls?.length) return;
  try {
    await prisma.message.update({
      where: { id: outboundId },
      data: { toolCalls: toolCalls as unknown as never },
    });
  } catch (err) {
    // The bubble is out; a retry would re-run the turn for a bookkeeping
    // write. History only loses this turn's tool trace.
    logger.error("inbound.tool_calls_attach_failed", {
      outboundId,
      err: err instanceof Error ? err.message : String(err),
    });
  }
}
