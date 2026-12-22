/**
 * Find-or-create a Village + provider + assigned-crew SMS group for one job.
 *
 * Scoped by bookingId (Conversation.jobId + collectedFacts.booking_id) so
 * schedule-change notifyCrew can target this thread instead of fanning out
 * 1:1 crew_dm texts. Modeled on customer-provider-group.ts: prefer the shared
 * room; fall back to 1:1 when the group cannot be created.
 */

import { stripEmDashes } from "@/agents/shared/strip-em-dashes";
import { blooioAdapter } from "@/lib/channels/blooio/adapter";
import {
  blooioAddGroupMember,
  blooioCreateGroupChat,
} from "@/lib/channels/blooio/client";
import { groupConversationSid } from "@/lib/channels/conversation-sid";
import {
  findIdempotentDispatch,
  recordIdempotentDispatch,
} from "@/lib/delivery/dispatch-idempotency";
import { dispatchToCrew } from "@/lib/delivery/dispatch-to-crew";
import { isEvalMode } from "@/lib/delivery/is-eval-mode";
import { getSmsSenderAddress } from "@/lib/delivery/sms-sender";
import { findTenantProviderActor } from "@/lib/identity/tenant-provider-actor";
import { tryNormalizePhone } from "@/lib/identity/normalize";
import { logger } from "@/lib/logger";
import { prisma } from "@/lib/prisma";
import * as providerData from "@/lib/provider/provider-data";

export type JobCrewGroupFallbackReason =
  | "provider_phone_missing"
  | "dual_role_same_phone"
  | "group_create_failed"
  | "no_crew_phones";

export type JobCrewGroupTarget = {
  /** Blooio chat id: group id, or unused when falling back to per-phone 1:1. */
  chatId: string;
  conversationId: string | null;
  isGroup: boolean;
  fromPhoneE164: string;
  /**
   * True when Blooio just created the group with `createBody` as the opener.
   * Callers should not re-send that same body.
   */
  createdWithOpener?: boolean;
  /** Blooio message id when the group was created with an opener body. */
  externalMessageId?: string | null;
  fallbackReason?: JobCrewGroupFallbackReason;
  /** Crew phones to text 1:1 when isGroup is false. */
  fallbackPhones?: string[];
};

async function resolveProviderPhone(tenantId: string): Promise<{
  phoneE164: string | null;
  actorId: string | null;
  businessName: string | null;
}> {
  const [snapshot, providerActor] = await Promise.all([
    providerData.getProviderSnapshot(tenantId),
    findTenantProviderActor(tenantId),
  ]);

  const fromSnapshot = snapshot?.ownerPhone
    ? tryNormalizePhone(snapshot.ownerPhone)
    : null;
  const fromActor = providerActor?.phoneE164
    ? tryNormalizePhone(providerActor.phoneE164)
    : null;

  return {
    phoneE164: fromSnapshot ?? fromActor,
    actorId: providerActor?.id ?? null,
    businessName: snapshot?.businessName?.trim() || null,
  };
}

function normalizeCrewPhones(phones: string[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of phones) {
    const e164 = tryNormalizePhone(raw);
    if (!e164 || seen.has(e164)) continue;
    seen.add(e164);
    out.push(e164);
  }
  return out;
}

/** Prefer Conversation.jobId; fall back to collectedFacts.booking_id (D3 notifyCrew). */
async function findBookingScopedTeamGroup(
  tenantId: string,
  bookingId: string,
): Promise<{
  id: string;
  blooioSid: string;
  participants: Array<{ phoneE164: string | null; role: string; actorId: string }>;
} | null> {
  const select = {
    id: true,
    blooioSid: true,
    participants: {
      where: { removedAt: null },
      select: { phoneE164: true, role: true, actorId: true },
    },
  } as const;

  const byJobId = await prisma.conversation.findFirst({
    where: {
      tenantId,
      mode: "team_group",
      active: true,
      jobId: bookingId,
      blooioSid: { startsWith: "group:" },
    },
    orderBy: { lastInboundAt: "desc" },
    select,
  });
  if (byJobId?.blooioSid) {
    return { ...byJobId, blooioSid: byJobId.blooioSid };
  }

  const byFacts = await prisma.conversation.findFirst({
    where: {
      tenantId,
      mode: "team_group",
      active: true,
      blooioSid: { startsWith: "group:" },
      context: {
        collectedFacts: { path: ["booking_id"], equals: bookingId },
      },
    },
    orderBy: { lastInboundAt: "desc" },
    select,
  });
  if (byFacts?.blooioSid) {
    return { ...byFacts, blooioSid: byFacts.blooioSid };
  }

  return null;
}

async function ensureCrewActor(
  phoneE164: string,
  tenantId: string,
): Promise<string> {
  const actor = await prisma.actor.upsert({
    where: { phoneE164 },
    update: {},
    create: {
      kind: "crew",
      phoneE164,
      tenantId,
      intakeVersion: 1,
    },
    select: { id: true },
  });
  return actor.id;
}

async function ensureProviderActor(
  phoneE164: string,
  tenantId: string,
  existingActorId: string | null,
): Promise<string> {
  if (existingActorId) return existingActorId;
  const created = await prisma.actor.upsert({
    where: { phoneE164 },
    update: { kind: "provider", tenantId },
    create: {
      kind: "provider",
      tenantId,
      phoneE164,
      intakeVersion: 1,
    },
    select: { id: true },
  });
  return created.id;
}

/** Add missing crew phones to an existing Blooio group + conversation participants. */
async function joinCrewOntoGroup(opts: {
  tenantId: string;
  conversationId: string;
  groupId: string;
  existingPhones: Set<string>;
  crewPhones: string[];
}): Promise<void> {
  for (const phone of opts.crewPhones) {
    if (opts.existingPhones.has(phone)) continue;

    const addResult = await blooioAddGroupMember({
      groupId: opts.groupId,
      contactId: phone,
    });
    if (!addResult.ok) {
      logger.warn("job_crew_group.join_blooio_failed", {
        tenantId: opts.tenantId,
        conversationId: opts.conversationId,
        phone,
        error: addResult.error,
      });
      // Still persist the participant so inbound replies / notifyCrew know
      // this phone belongs on the job thread once Blooio catches up.
    }

    const actorId = await ensureCrewActor(phone, opts.tenantId);
    try {
      await prisma.conversationParticipant.create({
        data: {
          conversationId: opts.conversationId,
          actorId,
          role: "crew",
          phoneE164: phone,
        },
      });
      opts.existingPhones.add(phone);
    } catch (err) {
      logger.warn("job_crew_group.join_persist_failed", {
        tenantId: opts.tenantId,
        conversationId: opts.conversationId,
        err: err instanceof Error ? err.message : String(err),
      });
    }
  }
}

/**
 * Resolve (find-or-create / join) the booking-scoped team_group for these crew
 * phones. Does not send follow-up text when reusing a group; create posts
 * `createBody` as the Blooio opener.
 */
export async function ensureJobCrewGroup(opts: {
  tenantId: string;
  bookingId: string;
  crewPhonesE164: string[];
  /** Opener text when Blooio creates a brand-new group. */
  createBody: string;
}): Promise<JobCrewGroupTarget | null> {
  const crewPhones = normalizeCrewPhones(opts.crewPhonesE164);
  if (crewPhones.length === 0) {
    return {
      chatId: "",
      conversationId: null,
      isGroup: false,
      fromPhoneE164: "",
      fallbackReason: "no_crew_phones",
      fallbackPhones: [],
    };
  }

  const fromPhoneE164 = await getSmsSenderAddress(opts.tenantId);
  if (!fromPhoneE164) return null;

  const provider = await resolveProviderPhone(opts.tenantId);
  const providerPhone = provider.phoneE164;

  if (!providerPhone) {
    logger.error("job_crew_group.provider_phone_missing", {
      tenantId: opts.tenantId,
      bookingId: opts.bookingId,
      reason: "resolveProviderPhone returned null; cannot create team_group",
    });
    return {
      chatId: crewPhones[0]!,
      conversationId: null,
      isGroup: false,
      fromPhoneE164,
      fallbackReason: "provider_phone_missing",
      fallbackPhones: crewPhones,
    };
  }

  // Crew phones that are not the provider (provider is already in the group).
  const distinctCrew = crewPhones.filter((p) => p !== providerPhone);
  if (distinctCrew.length === 0) {
    logger.warn("job_crew_group.dual_role_fallback", {
      tenantId: opts.tenantId,
      bookingId: opts.bookingId,
      reason: "every crew phone equals provider phone",
    });
    return {
      chatId: providerPhone,
      conversationId: null,
      isGroup: false,
      fromPhoneE164,
      fallbackReason: "dual_role_same_phone",
      fallbackPhones: crewPhones,
    };
  }

  const existing = await findBookingScopedTeamGroup(opts.tenantId, opts.bookingId);
  if (existing) {
    const groupId = existing.blooioSid.slice("group:".length);
    const existingPhones = new Set(
      existing.participants
        .map((p) => p.phoneE164)
        .filter((p): p is string => Boolean(p)),
    );
    await joinCrewOntoGroup({
      tenantId: opts.tenantId,
      conversationId: existing.id,
      groupId,
      existingPhones,
      crewPhones: distinctCrew,
    });
    return {
      chatId: groupId,
      conversationId: existing.id,
      isGroup: true,
      fromPhoneE164,
      createdWithOpener: false,
    };
  }

  // New group: provider + every distinct crew phone.
  const recipients = [providerPhone, ...distinctCrew];
  const createResult = await blooioCreateGroupChat({
    fromPhoneE164,
    recipientPhonesE164: recipients,
    body: stripEmDashes(opts.createBody),
    idempotencyKey: `group-create-crew:${opts.tenantId}:${opts.bookingId}`,
  });

  if (createResult.status !== "accepted" || !createResult.groupId) {
    logger.warn("job_crew_group.create_failed", {
      tenantId: opts.tenantId,
      bookingId: opts.bookingId,
      error: createResult.error ?? "no_group_id",
    });
    return {
      chatId: distinctCrew[0]!,
      conversationId: null,
      isGroup: false,
      fromPhoneE164,
      fallbackReason: "group_create_failed",
      fallbackPhones: distinctCrew,
    };
  }

  const groupId = createResult.groupId;
  const blooioSid = groupConversationSid(groupId);

  try {
    const providerActorId = await ensureProviderActor(
      providerPhone,
      opts.tenantId,
      provider.actorId,
    );

    const crewActors = await Promise.all(
      distinctCrew.map(async (phone) => ({
        phone,
        actorId: await ensureCrewActor(phone, opts.tenantId),
      })),
    );

    const conversation = await prisma.conversation.create({
      data: {
        tenantId: opts.tenantId,
        mode: "team_group",
        channels: ["sms"],
        primaryChannel: "sms",
        blooioSid,
        jobId: opts.bookingId,
        linkedProviderProfileId: opts.tenantId,
        active: true,
      },
      select: { id: true },
    });

    await prisma.conversationParticipant.createMany({
      data: [
        {
          conversationId: conversation.id,
          actorId: providerActorId,
          role: "provider",
          phoneE164: providerPhone,
        },
        ...crewActors.map((c) => ({
          conversationId: conversation.id,
          actorId: c.actorId,
          role: "crew" as const,
          phoneE164: c.phone,
        })),
      ],
    });

    // Stamp booking_id for D3 notifyCrew (jobId is primary; facts are fallback).
    await prisma.conversationContext.create({
      data: {
        conversationId: conversation.id,
        collectedFacts: {
          booking_id: opts.bookingId,
          __village_created_group: true,
          __group_setup_state: "done",
        },
        pendingAsks: [],
      },
    });

    return {
      chatId: groupId,
      conversationId: conversation.id,
      isGroup: true,
      fromPhoneE164,
      createdWithOpener: true,
      externalMessageId: createResult.messageSid || null,
    };
  } catch (err) {
    logger.warn("job_crew_group.persist_failed", {
      tenantId: opts.tenantId,
      bookingId: opts.bookingId,
      err: err instanceof Error ? err.message : String(err),
    });
    // Group exists on Blooio even if DB persist failed; opener already sent.
    return {
      chatId: groupId,
      conversationId: null,
      isGroup: true,
      fromPhoneE164,
      createdWithOpener: true,
      externalMessageId: createResult.messageSid || null,
    };
  }
}

export type DeliverJobCrewGroupResult =
  | { ok: true; isGroup: boolean; messageId: string | null }
  | { ok: false; reason: string };

/**
 * Ensure the booking team_group (or 1:1 fallback) and deliver the assignment
 * body. New groups already received `body` as the Blooio create opener; reused
 * / joined groups get an explicit send.
 */
export async function deliverJobCrewGroupMessage(opts: {
  tenantId: string;
  bookingId: string;
  crewPhonesE164: string[];
  body: string;
  idempotencyKey: string;
  /** Optional crewMemberId used only for 1:1 fallback ledger linkage. */
  primaryCrewMemberId?: string;
}): Promise<DeliverJobCrewGroupResult> {
  const body = stripEmDashes(opts.body);

  const cached = await findIdempotentDispatch(opts.tenantId, opts.idempotencyKey);
  if (cached) {
    return { ok: true, isGroup: false, messageId: cached.messageId };
  }

  const target = await ensureJobCrewGroup({
    tenantId: opts.tenantId,
    bookingId: opts.bookingId,
    crewPhonesE164: opts.crewPhonesE164,
    createBody: body,
  });

  if (!target) {
    return { ok: false, reason: "no_sms_route" };
  }

  if (!target.isGroup) {
    const phones = target.fallbackPhones ?? normalizeCrewPhones(opts.crewPhonesE164);
    if (phones.length === 0) {
      return { ok: false, reason: target.fallbackReason ?? "no_crew_phones" };
    }

    let lastMessageId: string | null = null;
    let anyOk = false;
    for (const phone of phones) {
      const result = await dispatchToCrew({
        tenantId: opts.tenantId,
        crewMemberId: opts.primaryCrewMemberId ?? opts.bookingId,
        toPhoneE164: phone,
        body,
        idempotencyKey: `${opts.idempotencyKey}:1to1:${phone}`,
      });
      if (result.ok) {
        anyOk = true;
        lastMessageId = result.messageId;
      }
    }
    return anyOk
      ? { ok: true, isGroup: false, messageId: lastMessageId }
      : { ok: false, reason: "sms_send_failed" };
  }

  let messageSid = "";
  if (target.createdWithOpener) {
    // Blooio create already delivered `body`. Record a local Message for the
    // inbox thread without calling Blooio again.
    messageSid = `group-opener:${opts.idempotencyKey}`;
  } else if (isEvalMode()) {
    messageSid = `eval-team-group:${opts.idempotencyKey}`;
  } else {
    const sendResult = await blooioAdapter.send({
      fromPhoneE164: target.fromPhoneE164,
      toPhoneE164: target.chatId,
      body,
    });
    if (sendResult.status !== "accepted") {
      logger.warn("job_crew_group.group_send_failed", {
        tenantId: opts.tenantId,
        bookingId: opts.bookingId,
        error: sendResult.error,
      });
      return { ok: false, reason: sendResult.error ?? "sms_send_failed" };
    }
    messageSid = sendResult.messageSid || "";
  }

  let messageId: string | null = null;
  if (target.conversationId) {
    const message = await prisma.message.create({
      data: {
        conversationId: target.conversationId,
        channel: "sms",
        direction: "outbound",
        authorActorId: null,
        status: "sent",
        body,
        blooioMessageSid: messageSid || null,
        toolCalls: [],
      },
      select: { id: true },
    });
    messageId = message.id;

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
  }

  return { ok: true, isGroup: true, messageId };
}
