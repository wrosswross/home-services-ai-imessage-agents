// The single send site for a hot inbound turn. Every reply bubble (agent
// talk bubbles, the homeowner reply, first-session scripts and polls) goes
// out through deliver(): send, stop typing, then persist the outbound row.

import { stripEmDashes } from "@/agents/shared/strip-em-dashes";
import {
  isNonUserFacingControlText,
  MAX_THREAD_SENDS,
} from "@/agents/shared/thread-send";
import type { SerializedToolCall } from "@/agents/shared/run-loop";
import type { BlooioSendMessageResult } from "@/lib/channels/blooio/client";
import { splitDoubleText } from "@/lib/delivery/double-text";
import { logInboundReplyLatency } from "@/lib/inbound/latency";
import { inboundTurnClass } from "@/lib/inbound/turn-class";
import { logger } from "@/lib/logger";
import { inboundReplyMaySend } from "@/lib/messaging/gate-customer-send";
import type { Ctx } from "@/lib/resolver";
import {
  inboundReplyTo,
  persistOutboundSmsMessage,
  type InboundSmsEventData,
  type OutboundSmsRecord,
} from "@/inngest/functions/inbound-reply";
import type { TypingControl } from "@/inngest/functions/inbound-typing";
import { gatewayDeps } from "@/lib/gateway/deps";
import {
  finishAdmittedSend,
  sendToCustomer,
} from "@/lib/gateway/send-to-customer";

/** Threads where the agent's reply reaches a customer. */
const CUSTOMER_FACING_MODES: ReadonlySet<string> = new Set([
  "homeowner_dm",
  "customer_group",
]);

export type ReplyDelivery = {
  /** One Blooio send. A bubble array goes out in one request. */
  body: string | string[];
  /** Persisted text when it differs from `body` (e.g. joined bubbles). */
  persistBody?: string;
  idempotencyKey: string;
  keepLinkInline?: boolean;
  toolCalls?: SerializedToolCall[];
  /** iMessage poll; `body` is the SMS fallback when the poll fails. */
  poll?: { title: string; options: string[]; idempotencyKey: string } | null;
  /** First-session script copy (for the latency log's outcome). */
  script?: boolean;
};

export type ReplySenderState = {
  sentCount: number;
  lastOutboundId: string | null;
  lastSid: string | null;
  /** Draft Links already delivered inside a reply this turn. */
  attachedPreviewUrls: Set<string>;
  /** Outbound rows that could not be written after their send went out. */
  pendingOutbound: OutboundSmsRecord[];
};

export type ReplySender = {
  deliver: (d: ReplyDelivery) => Promise<BlooioSendMessageResult>;
  /** Agent mid-turn / final bubble (talk turns). */
  sendTalkBubble: (
    text: string,
    toolCalls: SerializedToolCall[],
    idempotencyKey?: string,
  ) => Promise<void>;
  state: ReplySenderState;
};

export function createReplySender(opts: {
  ctx: Ctx;
  event: InboundSmsEventData;
  typing: TypingControl;
}): ReplySender {
  const { ctx, event, typing } = opts;
  const state: ReplySenderState = {
    sentCount: 0,
    lastOutboundId: null,
    lastSid: null,
    attachedPreviewUrls: new Set<string>(),
    pendingOutbound: [],
  };

  const sendPoll = async (
    poll: NonNullable<ReplyDelivery["poll"]>,
    chatId: string,
  ): Promise<BlooioSendMessageResult | null> => {
    const { blooioSendPoll } =
      await import("@/lib/channels/blooio/v2-resources");
    const sent = await blooioSendPoll({
      fromPhoneE164: event.to,
      chatId,
      title: poll.title,
      options: [...poll.options],
      idempotencyKey: poll.idempotencyKey,
    });
    if (!sent.ok) {
      logger.warn("inbound.first_session_poll_fallback_sms", {
        conversationId: ctx.conversationId,
        error: sent.error,
      });
      return null;
    }
    if (sent.pollId) {
      try {
        const { writeFirstSessionPollId } = await import("@/lib/first-session");
        await writeFirstSessionPollId(ctx.conversationId, sent.pollId);
      } catch (err) {
        // The poll is out. Failing the step here would re-run the turn.
        logger.error("inbound.first_session_poll_id_write_failed", {
          conversationId: ctx.conversationId,
          err: err instanceof Error ? err.message : String(err),
        });
      }
    }
    return { messageSid: sent.pollId ?? "", status: "accepted" };
  };

  // ── THE send site ────────────────────────────────────────────────────────
  // Retry safety: once a bubble is out, nothing after it may throw, or
  // Inngest re-runs the whole turn (agent, tools, first-session state). The
  // Blooio Idempotency-Key makes a re-send a replay (no second text), and a
  // failed outbound write is handed to the post-send persist-outbound step
  // instead of failing this one.
  const deliver = async (
    d: ReplyDelivery,
  ): Promise<BlooioSendMessageResult> => {
    const to = inboundReplyTo(event);

    // Customer-facing threads: the gateway's content guard
    // holds narration like "No existing invite to move, so I'll create a new
    // one." before it reaches a customer, and every reply is recorded.
    let gatewaySendId: string | null = null;
    if (CUSTOMER_FACING_MODES.has(ctx.mode) && !d.script) {
      const text = Array.isArray(d.body) ? d.body.join("\n") : d.body;
      let admission: Awaited<ReturnType<typeof sendToCustomer>> | null = null;
      try {
        admission = await sendToCustomer(
          {
            tenantId: ctx.tenantId,
            kind: "agent_reply",
            channel: "sms",
            to,
            ...(ctx.mode === "customer_group"
              ? { recipientKey: `group:${ctx.conversationId}` }
              : {}),
            body: text,
            conversationId: ctx.conversationId,
            customerActorId: ctx.mode === "homeowner_dm" ? ctx.actorId : null,
            inReplyToInboundAt: event.receivedAt
              ? new Date(event.receivedAt)
              : null,
            // The reply path has its own setting gate (inboundReplyMaySend).
            skipSettings: true,
            deliver: false,
          },
          gatewayDeps,
        );
      } catch (err) {
        // Fail open: a gateway problem (say, its table not migrated yet) must
        // never stop a reply. The content guard is skipped for this bubble.
        logger.error("inbound.reply_gateway_unavailable", {
          conversationId: ctx.conversationId,
          err: err instanceof Error ? err.message : String(err),
        });
      }
      if (admission?.status === "held") {
        typing.stopTyping({ replied: false });
        logger.error("inbound.reply_held_by_gateway", {
          conversationId: ctx.conversationId,
          reason: admission.reason,
        });
        return {
          messageSid: "",
          status: "failed",
          error: `held:${admission.reason}`,
        };
      }
      // A replayed turn re-sends the same bubble; Blooio's key makes it a no-op.
      gatewaySendId =
        admission?.status === "admitted" ? admission.sendId : null;
    }

    let result = d.poll ? await sendPoll(d.poll, to) : null;
    // Agent replies ending in a short question go out as two bubbles, like a
    // person double-texting. Scripts and link previews keep their own shape.
    const doubleText =
      !d.poll && !d.script && !d.keepLinkInline && typeof d.body === "string"
        ? splitDoubleText(d.body)
        : null;
    if (!result) {
      const { blooioSendSmsPreferLinkPreview } =
        await import("@/lib/delivery/sms-link-preview");
      result = await blooioSendSmsPreferLinkPreview({
        fromPhoneE164: event.to,
        toPhoneE164: to,
        body: doubleText ?? d.body,
        keepLinkInline: d.keepLinkInline,
        idempotencyKey: d.idempotencyKey,
      });
    }
    typing.stopTyping({ replied: result.status === "accepted" });
    if (gatewaySendId) {
      // Recording must never fail a send that already went out.
      await finishAdmittedSend(
        gatewaySendId,
        result.status === "accepted"
          ? { ok: true, externalId: result.messageSid || null }
          : { ok: false, reason: result.error ?? "send_failed" },
        gatewayDeps,
      ).catch((err) =>
        logger.warn("inbound.reply_gateway_record_failed", {
          err: err instanceof Error ? err.message : String(err),
        }),
      );
    }
    // The first accepted bubble is what the person waited for.
    if (state.sentCount === 0 && result.status === "accepted") {
      logInboundReplyLatency({
        conversationId: ctx.conversationId,
        mode: ctx.mode,
        turnClass: inboundTurnClass(ctx.mode, d.script ?? false),
        outcome: d.script ? "script" : "agent",
        webhookAt: event.webhookAt,
        receivedAt: event.receivedAt,
      });
    }

    const record: OutboundSmsRecord = {
      conversationId: ctx.conversationId,
      body:
        d.persistBody ?? (Array.isArray(d.body) ? d.body.join("\n") : d.body),
      status: result.status === "accepted" ? "sent" : "failed",
      blooioMessageSid: result.messageSid || null,
      errorReason: result.error ?? null,
      toolCalls: d.toolCalls ?? [],
    };
    state.sentCount += 1;
    state.lastSid = result.messageSid;
    try {
      state.lastOutboundId = (await persistOutboundSmsMessage(record)).id;
    } catch (err) {
      logger.error("inbound.outbound_persist_deferred", {
        conversationId: ctx.conversationId,
        err: err instanceof Error ? err.message : String(err),
      });
      state.lastOutboundId = null;
      state.pendingOutbound.push(record);
    }
    return result;
  };

  const sendTalkBubble = async (
    text: string,
    toolCalls: SerializedToolCall[],
    idempotencyKey?: string,
  ): Promise<void> => {
    const { attachDeferredDocumentPreview } =
      await import("@/lib/delivery/sms-link-preview");
    const preview = attachDeferredDocumentPreview(
      stripEmDashes(text),
      toolCalls,
      state.attachedPreviewUrls,
    );
    // The draft Link must reach the provider even past the bubble cap.
    if (state.sentCount >= MAX_THREAD_SENDS && !preview.url) return;
    const body = preview.body;
    // Defense in depth: model control tokens are never transport content.
    if (!body || isNonUserFacingControlText(body)) return;
    if (
      (ctx.mode === "homeowner_dm" || ctx.mode === "customer_group") &&
      !(await inboundReplyMaySend({
        tenantId: ctx.tenantId,
        messageType: "conversationalReplies",
        phone: event.from,
      }))
    ) {
      return;
    }
    const sendResult = await deliver({
      body,
      keepLinkInline: preview.url !== null,
      toolCalls,
      idempotencyKey:
        idempotencyKey ??
        (state.sentCount === 0
          ? `inbound-reply:${event.messageSid}`
          : `inbound-reply:${event.messageSid}:${state.sentCount + 1}`),
    });
    if (preview.url && sendResult.status === "accepted") {
      // A bubble can carry several draft Links (two invoices in one turn).
      for (const url of preview.urls) state.attachedPreviewUrls.add(url);
    }
  };

  return { deliver, sendTalkBubble, state };
}
