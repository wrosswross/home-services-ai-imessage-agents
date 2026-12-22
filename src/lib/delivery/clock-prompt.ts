import { blooioAdapter } from "@/lib/channels/blooio/adapter";
import { CLOCK_PROMPT_TEXT } from "@/lib/crew/clock-prompt-copy";
import { recordClockPrompt } from "@/lib/crew/clock-prompt-context";
import { dispatchToCrew } from "@/lib/delivery/dispatch-to-crew";
import {
  deliverJobCrewGroupMessage,
  ensureJobCrewGroup,
} from "@/lib/delivery/job-crew-group";
import { findIdempotentDispatch, recordIdempotentDispatch } from "@/lib/delivery/dispatch-idempotency";
import { isEvalMode } from "@/lib/delivery/is-eval-mode";
import { logger } from "@/lib/logger";
import { prisma } from "@/lib/prisma";

export type DeliverClockPromptResult =
  | {
      ok: true;
      conversationId: string;
      messageId: string;
      externalMessageId: string | null;
    }
  | { ok: false; reason: string };

export async function deliverClockPromptMessage(opts: {
  tenantId: string;
  bookingId: string;
  jobDayId: string;
  scheduledStartSnapshot: string;
  crewPhonesE164: string[];
  idempotencyKey: string;
  scope: "group" | "late_assignee";
  lateAssigneePhoneE164?: string;
  lateAssigneeCrewMemberId?: string;
}): Promise<DeliverClockPromptResult> {
  const cached = await findIdempotentDispatch(opts.tenantId, opts.idempotencyKey);
  if (cached?.messageId) {
    const message = await prisma.message.findUnique({
      where: { id: cached.messageId },
      select: { id: true, blooioMessageSid: true, conversationId: true },
    });
    if (message) {
      return {
        ok: true,
        conversationId: message.conversationId,
        messageId: message.id,
        externalMessageId: message.blooioMessageSid,
      };
    }
  }

  if (opts.scope === "late_assignee") {
    const phone = opts.lateAssigneePhoneE164 ?? opts.crewPhonesE164[0];
    if (!phone || !opts.lateAssigneeCrewMemberId) {
      return { ok: false, reason: "late_assignee_missing" };
    }
    const sent = await dispatchToCrew({
      tenantId: opts.tenantId,
      crewMemberId: opts.lateAssigneeCrewMemberId,
      toPhoneE164: phone,
      body: CLOCK_PROMPT_TEXT,
      idempotencyKey: opts.idempotencyKey,
    });
    if (!sent.ok) return { ok: false, reason: sent.reason };

    const message = await prisma.message.findUnique({
      where: { id: sent.messageId },
      select: { id: true, blooioMessageSid: true, conversationId: true },
    });
    if (!message) return { ok: false, reason: "message_missing" };

    await recordClockPrompt(message.conversationId, {
      jobDayId: opts.jobDayId,
      scheduledStartSnapshot: opts.scheduledStartSnapshot,
      conversationId: message.conversationId,
      messageId: message.id,
      externalMessageId: message.blooioMessageSid,
    });

    return {
      ok: true,
      conversationId: message.conversationId,
      messageId: message.id,
      externalMessageId: message.blooioMessageSid,
    };
  }

  const target = await ensureJobCrewGroup({
    tenantId: opts.tenantId,
    bookingId: opts.bookingId,
    crewPhonesE164: opts.crewPhonesE164,
    createBody: CLOCK_PROMPT_TEXT,
  });

  if (!target) return { ok: false, reason: "no_sms_route" };

  if (!target.isGroup) {
    const delivered = await deliverJobCrewGroupMessage({
      tenantId: opts.tenantId,
      bookingId: opts.bookingId,
      crewPhonesE164: opts.crewPhonesE164,
      body: CLOCK_PROMPT_TEXT,
      idempotencyKey: opts.idempotencyKey,
      primaryCrewMemberId: opts.lateAssigneeCrewMemberId,
    });
    if (!delivered.ok || !delivered.messageId) {
      return { ok: false, reason: delivered.ok ? "message_missing" : delivered.reason };
    }
    const message = await prisma.message.findUnique({
      where: { id: delivered.messageId },
      select: { id: true, blooioMessageSid: true, conversationId: true },
    });
    if (!message) return { ok: false, reason: "message_missing" };
    await recordClockPrompt(message.conversationId, {
      jobDayId: opts.jobDayId,
      scheduledStartSnapshot: opts.scheduledStartSnapshot,
      conversationId: message.conversationId,
      messageId: message.id,
      externalMessageId: message.blooioMessageSid,
    });
    return {
      ok: true,
      conversationId: message.conversationId,
      messageId: message.id,
      externalMessageId: message.blooioMessageSid,
    };
  }

  let externalMessageId: string | null = target.externalMessageId ?? null;
  let messageSid = "";
  if (target.createdWithOpener) {
    messageSid = externalMessageId || `group-opener:${opts.idempotencyKey}`;
  } else if (isEvalMode()) {
    messageSid = `eval-clock-prompt:${opts.idempotencyKey}`;
  } else {
    const sendResult = await blooioAdapter.send({
      fromPhoneE164: target.fromPhoneE164,
      toPhoneE164: target.chatId,
      body: CLOCK_PROMPT_TEXT,
    });
    if (sendResult.status !== "accepted") {
      logger.warn("clock_prompt.group_send_failed", {
        tenantId: opts.tenantId,
        jobDayId: opts.jobDayId,
        error: sendResult.error,
      });
      return { ok: false, reason: sendResult.error ?? "sms_send_failed" };
    }
    messageSid = sendResult.messageSid || "";
    externalMessageId = sendResult.messageSid || null;
  }

  if (!target.conversationId) {
    return { ok: false, reason: "conversation_missing" };
  }

  const message = await prisma.message.create({
    data: {
      conversationId: target.conversationId,
      channel: "sms",
      direction: "outbound",
      authorActorId: null,
      status: "sent",
      body: CLOCK_PROMPT_TEXT,
      blooioMessageSid: messageSid || null,
      toolCalls: [],
    },
    select: { id: true },
  });

  if (messageSid && !isEvalMode() && !target.createdWithOpener) {
    await prisma.transportLedger.create({
      data: {
        tenantId: opts.tenantId,
        messageId: message.id,
        channel: "sms",
        direction: "outbound",
        provider: "blooio",
        costMicros: BigInt(0),
        externalId: messageSid,
      },
    });
  }

  await recordIdempotentDispatch({
    tenantId: opts.tenantId,
    conversationId: target.conversationId,
    customerActorId: null,
    idempotencyKey: opts.idempotencyKey,
    channel: "sms",
    messageId: message.id,
  });

  await prisma.conversation.update({
    where: { id: target.conversationId },
    data: { lastOutboundAt: new Date() },
  });

  await recordClockPrompt(target.conversationId, {
    jobDayId: opts.jobDayId,
    scheduledStartSnapshot: opts.scheduledStartSnapshot,
    conversationId: target.conversationId,
    messageId: message.id,
    externalMessageId,
  });

  return {
    ok: true,
    conversationId: target.conversationId,
    messageId: message.id,
    externalMessageId,
  };
}
