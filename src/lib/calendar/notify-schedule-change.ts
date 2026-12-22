// Fan-out schedule changes to provider (SMS + durable event) and crew
// (booking-scoped team_group when present, else 1:1 SMS to assigned crew phones).
//
// D4 note: when job-crew-group lands, wire Conversation.jobId (or
// collectedFacts.booking_id) on the per-booking team_group so
// findBookingScopedTeamGroup below prefers that thread. Until then we must NOT
// pick an arbitrary tenant team_group by lastInboundAt (wrong with multiple crews).

import { Prisma } from "@prisma/client";

import { blooioAdapter } from "@/lib/channels/blooio/adapter";
import { mergeCollectedFacts } from "@/lib/calendar/calendar-facts";
import { isEvalMode } from "@/lib/delivery/is-eval-mode";
import { notifyProvider } from "@/lib/delivery/notify-provider";
import { getSmsSenderAddress } from "@/lib/delivery/sms-sender";
import { tryNormalizePhone } from "@/lib/identity/normalize";
import { localizeCrewScheduleMessage } from "@/lib/locale/schedule-change-copy";
import { translateProviderNotifyMessage } from "@/lib/locale/translate-provider-notify";
import { logger } from "@/lib/logger";
import { prisma } from "@/lib/prisma";

export type ScheduleChangeKind = "reschedule" | "cancel" | "change_order";

type NotifyScheduleChangeOpts = {
  tenantId: string;
  bookingId?: string | null;
  kind: ScheduleChangeKind;
  summary: string;
  sourceConversationId?: string;
  pendingRequest?: Record<string, unknown>;
  customerActorId?: string | null;
  idempotencyKey?: string;
  /** When true, skip provider_dm SMS (customer group already carries the notice). */
  skipProvider?: boolean;
};

async function findIdempotentNotify(
  tenantId: string,
  idempotencyKey: string,
): Promise<boolean> {
  const existing = await prisma.conversationEvent.findFirst({
    where: {
      tenantId,
      kind: "schedule_change",
      metadata: {
        path: ["idempotencyKey"],
        equals: idempotencyKey,
      },
    },
    select: { id: true },
  });
  return !!existing;
}

/** Phones for crew assigned to a booking via dispatches and/or assignments. */
async function getAssignedCrewPhones(
  tenantId: string,
  bookingId: string,
): Promise<string[]> {
  const rows = await prisma.$queryRaw<Array<{ phone: string }>>(Prisma.sql`
    SELECT DISTINCT phone FROM (
      SELECT cm.phone
      FROM public.crew_dispatches d
      JOIN public.crew_members cm ON cm.id = d.crew_member_id
      WHERE d.provider_profile_id = ${tenantId}::uuid
        AND d.booking_id = ${bookingId}::uuid
        AND cm.is_active = true
        AND cm.phone IS NOT NULL
        AND btrim(cm.phone) <> ''

      UNION

      SELECT cm.phone
      FROM public.crew_dispatches d
      JOIN public.crew_dispatch_assignments a ON a.dispatch_id = d.id
      JOIN public.crew_members cm ON cm.id = a.crew_member_id
      WHERE d.provider_profile_id = ${tenantId}::uuid
        AND d.booking_id = ${bookingId}::uuid
        AND cm.is_active = true
        AND cm.phone IS NOT NULL
        AND btrim(cm.phone) <> ''
    ) phones
  `);

  const normalized: string[] = [];
  const seen = new Set<string>();
  for (const row of rows) {
    const e164 = tryNormalizePhone(row.phone);
    if (!e164 || seen.has(e164)) continue;
    seen.add(e164);
    normalized.push(e164);
  }
  return normalized;
}

async function sendCrewSms(opts: {
  tenantId: string;
  conversationId: string | null;
  toPhoneE164: string;
  body: string;
  evalSidPrefix: string;
}): Promise<void> {
  if (isEvalMode()) {
    if (opts.conversationId) {
      await prisma.message.create({
        data: {
          conversationId: opts.conversationId,
          channel: "sms",
          direction: "outbound",
          authorActorId: null,
          status: "sent",
          body: opts.body,
          blooioMessageSid: `${opts.evalSidPrefix}:${Date.now()}`,
          toolCalls: [],
        },
      });
    }
    return;
  }

  const senderAddress = await getSmsSenderAddress(opts.tenantId);

  if (!senderAddress) {
    logger.warn("notify_schedule_change.no_sms_endpoint", {
      tenantId: opts.tenantId,
    });
    return;
  }

  const sendResult = await blooioAdapter.send({
    fromPhoneE164: senderAddress,
    toPhoneE164: opts.toPhoneE164,
    body: opts.body,
  });

  if (opts.conversationId) {
    await prisma.message.create({
      data: {
        conversationId: opts.conversationId,
        channel: "sms",
        direction: "outbound",
        authorActorId: null,
        status: sendResult.status === "accepted" ? "sent" : "failed",
        body: opts.body,
        blooioMessageSid: sendResult.messageSid || null,
        errorReason: sendResult.error ?? null,
        toolCalls: [],
      },
    });
  }

  if (sendResult.messageSid) {
    await prisma.transportLedger.create({
      data: {
        tenantId: opts.tenantId,
        channel: "sms",
        direction: "outbound",
        provider: "blooio",
        costMicros: BigInt(0),
        externalId: sendResult.messageSid,
      },
    });
  }
}

async function notifyCrewTeamGroup(opts: {
  tenantId: string;
  body: string;
  conversationId: string;
  blooioSid: string;
}): Promise<void> {
  const groupId = opts.blooioSid.replace(/^group:/, "");
  await sendCrewSms({
    tenantId: opts.tenantId,
    conversationId: opts.conversationId,
    toPhoneE164: groupId,
    body: opts.body,
    evalSidPrefix: "eval-team-notify",
  });
}

/** 1:1 SMS fan-out when no active team_group exists. */
async function notifyCrewAssignedOneToOne(opts: {
  tenantId: string;
  bookingId?: string | null;
  body: string;
}): Promise<void> {
  if (!opts.bookingId) {
    logger.info("notify_schedule_change.no_crew_route", {
      tenantId: opts.tenantId,
      reason: "no_booking_id",
    });
    return;
  }

  const phones = await getAssignedCrewPhones(opts.tenantId, opts.bookingId);
  if (phones.length === 0) {
    logger.info("notify_schedule_change.no_crew_route", {
      tenantId: opts.tenantId,
      bookingId: opts.bookingId,
      reason: "no_assigned_crew",
    });
    return;
  }

  for (const phone of phones) {
    const crewConv = await prisma.conversation.findFirst({
      where: {
        tenantId: opts.tenantId,
        mode: "crew_dm",
        active: true,
        blooioSid: phone,
      },
      select: { id: true },
    });

    await sendCrewSms({
      tenantId: opts.tenantId,
      conversationId: crewConv?.id ?? null,
      toPhoneE164: phone,
      body: opts.body,
      evalSidPrefix: "eval-crew-notify",
    });
  }
}

/** Prefer a team_group already linked to this booking (jobId or facts). */
async function findBookingScopedTeamGroup(
  tenantId: string,
  bookingId: string,
): Promise<{ id: string; blooioSid: string } | null> {
  const byJobId = await prisma.conversation.findFirst({
    where: {
      tenantId,
      mode: "team_group",
      active: true,
      jobId: bookingId,
      blooioSid: { not: null },
    },
    orderBy: { lastInboundAt: "desc" },
    select: { id: true, blooioSid: true },
  });
  if (byJobId?.blooioSid) {
    return { id: byJobId.id, blooioSid: byJobId.blooioSid };
  }

  // Fallback: agent paths may stamp booking_id into collectedFacts before jobId.
  const byFacts = await prisma.conversation.findFirst({
    where: {
      tenantId,
      mode: "team_group",
      active: true,
      blooioSid: { not: null },
      context: {
        collectedFacts: { path: ["booking_id"], equals: bookingId },
      },
    },
    orderBy: { lastInboundAt: "desc" },
    select: { id: true, blooioSid: true },
  });
  if (byFacts?.blooioSid) {
    return { id: byFacts.id, blooioSid: byFacts.blooioSid };
  }

  return null;
}

async function notifyCrew(opts: {
  tenantId: string;
  bookingId?: string | null;
  body: string;
}): Promise<void> {
  if (opts.bookingId) {
    const scoped = await findBookingScopedTeamGroup(opts.tenantId, opts.bookingId);
    if (scoped) {
      await notifyCrewTeamGroup({
        tenantId: opts.tenantId,
        body: opts.body,
        conversationId: scoped.id,
        blooioSid: scoped.blooioSid,
      });
      return;
    }

    // No booking-scoped group yet (D4 owns per-job crew groups). Fan out to
    // assigned crew phones / existing crew_dm threads instead of a random
    // tenant team_group.
    logger.info("notify_schedule_change.no_booking_team_group", {
      tenantId: opts.tenantId,
      bookingId: opts.bookingId,
    });
    await notifyCrewAssignedOneToOne(opts);
    return;
  }

  // No booking id: best-effort tenant team_group (legacy / non-job notices).
  const teamConv = await prisma.conversation.findFirst({
    where: { tenantId: opts.tenantId, mode: "team_group", active: true },
    orderBy: { lastInboundAt: "desc" },
    select: { id: true, blooioSid: true },
  });

  if (teamConv?.blooioSid) {
    await notifyCrewTeamGroup({
      tenantId: opts.tenantId,
      body: opts.body,
      conversationId: teamConv.id,
      blooioSid: teamConv.blooioSid,
    });
    return;
  }

  logger.info("notify_schedule_change.no_team_group", { tenantId: opts.tenantId });
}

/** Notify provider and crew about a schedule or scope change. */
export async function notifyScheduleChange(
  opts: NotifyScheduleChangeOpts,
): Promise<{ ok: true } | { ok: false; reason: string }> {
  if (opts.idempotencyKey) {
    const already = await findIdempotentNotify(opts.tenantId, opts.idempotencyKey);
    if (already) return { ok: true };
  }

  const pendingFacts = opts.pendingRequest
    ? {
        ...(opts.kind === "change_order"
          ? { pending_change_order_request: opts.pendingRequest }
          : { pending_reschedule_request: opts.pendingRequest }),
      }
    : undefined;

  const { text: providerMessage, language } = await translateProviderNotifyMessage(
    opts.tenantId,
    opts.summary,
    "schedule_change",
  );

  if (!opts.skipProvider) {
    const providerResult = await notifyProvider({
      tenantId: opts.tenantId,
      message: providerMessage,
      sourceConversationId: opts.sourceConversationId,
      pendingFacts,
    });

    if (!providerResult.ok) {
      return providerResult;
    }
  } else if (pendingFacts && opts.sourceConversationId) {
    await mergeCollectedFacts(opts.sourceConversationId, pendingFacts);
  }

  const providerConv = await prisma.conversation.findFirst({
    where: { tenantId: opts.tenantId, mode: "provider_dm", active: true },
    orderBy: { lastInboundAt: "desc" },
    select: { id: true },
  });

  if (providerConv) {
    await prisma.conversationEvent.create({
      data: {
        tenantId: opts.tenantId,
        conversationId: providerConv.id,
        customerActorId: opts.customerActorId ?? null,
        kind: "schedule_change",
        summary: providerMessage,
        metadata: {
          kind: opts.kind,
          bookingId: opts.bookingId ?? null,
          sourceConversationId: opts.sourceConversationId ?? null,
          idempotencyKey: opts.idempotencyKey ?? null,
          skipProvider: opts.skipProvider === true,
        },
      },
    });
  }

  const crewMessage = localizeCrewScheduleMessage(opts.kind, providerMessage, language);

  await notifyCrew({
    tenantId: opts.tenantId,
    bookingId: opts.bookingId,
    body: crewMessage,
  });

  if (opts.sourceConversationId && opts.pendingRequest && opts.kind !== "change_order") {
    await mergeCollectedFacts(opts.sourceConversationId, {
      pending_reschedule_request: null,
    });
  }

  return { ok: true };
}
