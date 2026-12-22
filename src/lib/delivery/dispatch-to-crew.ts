// Server-side crew SMS dispatch: shared by relay_to_crew and other crew sends.
// Mirrors dispatch-to-customer outbound patterns (Blooio + message/ledger writes)
// but targets public.crew_members phones via crew_dm threads.

import { Prisma } from "@prisma/client";

import { blooioAdapter } from "@/lib/channels/blooio/adapter";
import { dmConversationSid } from "@/lib/channels/conversation-sid";
import { isEvalMode } from "@/lib/delivery/is-eval-mode";
import { getSmsSenderAddress } from "@/lib/delivery/sms-sender";
import { tryNormalizePhone } from "@/lib/identity/normalize";
import { logger } from "@/lib/logger";
import { prisma } from "@/lib/prisma";
import { stripEmDashes } from "@/agents/shared/strip-em-dashes";

export type DispatchToCrewResult =
  | { ok: true; channel: "sms"; messageId: string }
  | { ok: false; reason: string };

type DispatchOpts = {
  tenantId: string;
  /** public.crew_members.id */
  crewMemberId: string;
  toPhoneE164: string;
  body: string;
  idempotencyKey: string;
  /** Optional pre-resolved crew actor for conversation linkage. */
  crewActorId?: string | null;
};

type IdempotencyRecord = {
  channel?: "sms";
  messageId?: string;
};

async function findIdempotentDispatch(
  tenantId: string,
  idempotencyKey: string,
): Promise<DispatchToCrewResult | null> {
  const existing = await prisma.conversationEvent.findFirst({
    where: {
      tenantId,
      metadata: {
        path: ["dispatchIdempotencyKey"],
        equals: idempotencyKey,
      },
    },
    select: { metadata: true },
    orderBy: { createdAt: "desc" },
  });

  if (!existing) return null;

  const meta = existing.metadata as IdempotencyRecord & {
    dispatchIdempotencyKey?: string;
  };
  if (meta.messageId && meta.channel === "sms") {
    return { ok: true, channel: "sms", messageId: meta.messageId };
  }

  return null;
}

async function recordIdempotentDispatch(opts: {
  tenantId: string;
  conversationId: string;
  crewActorId: string | null;
  idempotencyKey: string;
  messageId: string;
}): Promise<void> {
  await prisma.conversationEvent.create({
    data: {
      tenantId: opts.tenantId,
      conversationId: opts.conversationId,
      customerActorId: opts.crewActorId,
      kind: "status_change",
      summary: "Crew message dispatched",
      metadata: {
        dispatchIdempotencyKey: opts.idempotencyKey,
        channel: "sms",
        messageId: opts.messageId,
        target: "crew",
      },
    },
  });
}

/**
 * Ensure a crew_dm conversation exists for this phone under the tenant,
 * optionally linking the crew actor as a participant.
 *
 * Uses the canonical Blooio SID ("<crewPhone>_<villageNumber>") so inbound
 * replies resolve into the same thread. Still matches legacy bare-phone SIDs
 * and migrates them when safe.
 */
async function ensureCrewConversation(opts: {
  tenantId: string;
  phoneE164: string;
  villageNumber: string;
  crewActorId?: string | null;
}): Promise<string> {
  const canonicalSid = dmConversationSid(opts.phoneE164, opts.villageNumber);

  const existing = await prisma.conversation.findFirst({
    where: {
      tenantId: opts.tenantId,
      mode: "crew_dm",
      active: true,
      blooioSid: { in: [canonicalSid, opts.phoneE164] },
    },
    select: { id: true, blooioSid: true },
  });

  if (existing) {
    if (existing.blooioSid === opts.phoneE164 && existing.blooioSid !== canonicalSid) {
      try {
        await prisma.conversation.update({
          where: { id: existing.id },
          data: { blooioSid: canonicalSid },
        });
      } catch (err) {
        // Canonical SID already taken: keep the legacy bare-phone SID.
        if (
          !(
            err instanceof Prisma.PrismaClientKnownRequestError &&
            err.code === "P2002"
          )
        ) {
          throw err;
        }
      }
    }
    return existing.id;
  }

  const created = await prisma.conversation.create({
    data: {
      tenantId: opts.tenantId,
      mode: "crew_dm",
      channels: ["sms"],
      primaryChannel: "sms",
      blooioSid: canonicalSid,
      active: true,
    },
    select: { id: true },
  });

  if (opts.crewActorId) {
    await prisma.conversationParticipant.create({
      data: {
        conversationId: created.id,
        actorId: opts.crewActorId,
        role: "crew",
        phoneE164: opts.phoneE164,
      },
    });
  }

  return created.id;
}

/** Deliver an outbound SMS to a crew member via Blooio. */
export async function dispatchToCrew(
  opts: DispatchOpts,
): Promise<DispatchToCrewResult> {
  // Enforce no-em-dash policy for agent-originated crew copy.
  opts = { ...opts, body: stripEmDashes(opts.body) };
  const cached = await findIdempotentDispatch(opts.tenantId, opts.idempotencyKey);
  if (cached) return cached;

  const phoneE164 = tryNormalizePhone(opts.toPhoneE164);
  if (!phoneE164) {
    return { ok: false, reason: "invalid_phone" };
  }

  // Prefer an existing actor by phone so replies classify as crew_dm.
  let crewActorId = opts.crewActorId ?? null;
  if (!crewActorId) {
    const actor = await prisma.actor.findUnique({
      where: { phoneE164 },
      select: { id: true },
    });
    crewActorId = actor?.id ?? null;
  }

  // Resolve once: used for both conversation SID and the Blooio from-number.
  const senderAddress = await getSmsSenderAddress(opts.tenantId);

  if (isEvalMode()) {
    const conversationId = senderAddress
      ? await ensureCrewConversation({
          tenantId: opts.tenantId,
          phoneE164,
          villageNumber: senderAddress,
          crewActorId,
        })
      : (
          await prisma.conversation.create({
            data: {
              tenantId: opts.tenantId,
              mode: "crew_dm",
              channels: ["sms"],
              primaryChannel: "sms",
              blooioSid: phoneE164,
              active: true,
            },
            select: { id: true },
          })
        ).id;

    const message = await prisma.message.create({
      data: {
        conversationId,
        channel: "sms",
        direction: "outbound",
        authorActorId: null,
        status: "sent",
        body: opts.body,
        blooioMessageSid: `eval-crew-dispatch:${opts.idempotencyKey}`,
        toolCalls: [],
      },
      select: { id: true },
    });

    await recordIdempotentDispatch({
      tenantId: opts.tenantId,
      conversationId,
      crewActorId,
      idempotencyKey: opts.idempotencyKey,
      messageId: message.id,
    });

    return { ok: true, channel: "sms", messageId: message.id };
  }

  if (!senderAddress) {
    return { ok: false, reason: "no_sms_route" };
  }

  const conversationId = await ensureCrewConversation({
    tenantId: opts.tenantId,
    phoneE164,
    villageNumber: senderAddress,
    crewActorId,
  });

  const sendResult = await blooioAdapter.send({
    fromPhoneE164: senderAddress,
    toPhoneE164: phoneE164,
    body: opts.body,
  });

  const message = await prisma.message.create({
    data: {
      conversationId,
      channel: "sms",
      direction: "outbound",
      authorActorId: null,
      status: sendResult.status === "accepted" ? "sent" : "failed",
      body: opts.body,
      blooioMessageSid: sendResult.messageSid || null,
      errorReason: sendResult.error ?? null,
      toolCalls: [],
    },
    select: { id: true },
  });

  if (sendResult.messageSid) {
    await prisma.transportLedger.create({
      data: {
        tenantId: opts.tenantId,
        messageId: message.id,
        channel: "sms",
        direction: "outbound",
        provider: "blooio",
        costMicros: BigInt(0),
        externalId: sendResult.messageSid,
      },
    });
  }

  if (sendResult.status !== "accepted") {
    logger.warn("dispatch_to_crew.sms_failed", {
      tenantId: opts.tenantId,
      crewMemberId: opts.crewMemberId,
      error: sendResult.error,
    });
    return { ok: false, reason: sendResult.error ?? "sms_send_failed" };
  }

  await recordIdempotentDispatch({
    tenantId: opts.tenantId,
    conversationId,
    crewActorId,
    idempotencyKey: opts.idempotencyKey,
    messageId: message.id,
  });

  await prisma.conversation.update({
    where: { id: conversationId },
    data: { lastOutboundAt: new Date() },
  });

  return { ok: true, channel: "sms", messageId: message.id };
}
