// Place a customer's instant quote time pick, from either entry point (the
// quiz on the booking page, or the request_quoted_time tool on a text reply).
// claimInstantQuoteHold decides what the pick is; this does the follow-through:
//
// - held: wake the waiting text-back, put the time on the Needs You task and
//   the commitments ledger, and ask the provider to confirm.
// - change_requested: the lead already has a hold. Nothing is held or booked;
//   the provider is asked to move the existing hold or keep it.
// - duplicate: the same time again. Nothing happens.
//
// The provider agent books a confirmed hold with send_calendar_invite; the
// briefing's recent activity carries the exact startIso it needs.

import { notifyProvider } from "@/lib/delivery/notify-provider";
import { recordTaskEvent } from "@/lib/inbox/task-events";
import { inngest } from "@/lib/inngest";
import { claimInstantQuoteHold } from "@/lib/instant-quote/hold-ledger";
import {
  INSTANT_QUOTE_TIME_PICKED_EVENT,
  TIME_PICK_EVENT_SOURCE,
  formatTimePickDated,
  formatTimePickLabel,
  wallClockToOffsetIso,
  type InstantQuoteHoldVia,
  type InstantQuoteTimePick,
  type InstantQuoteTimePickedEventData,
} from "@/lib/instant-quote/time-pick";
import { localizeProviderCopy } from "@/lib/locale/localize-provider-copy";
import { loadProviderPreferredLanguage } from "@/lib/locale/preferred-language";
import { logger } from "@/lib/logger";
import { prisma } from "@/lib/prisma";
import * as providerData from "@/lib/provider/provider-data";
import { getProviderTimezone } from "@/lib/scheduling/timezone";
import { wallClockToInstant } from "@/lib/scheduling/wall-clock";

export type PlaceHoldInput = {
  tenantId: string;
  leadId: string;
  /** Wall-clock ISO (09:00Z = 9 AM provider time). */
  scheduledAt: string;
  /** "Tuesday at 9 AM". */
  label: string;
  via: InstantQuoteHoldVia;
  customerName: string;
  estimate: string | null;
  /** The storefront-lead thread for this lead. */
  conversationId: string;
  customerActorId: string;
};

export type PlaceHoldResult =
  | { kind: "held"; holdId: string; providerNotified: boolean; taskId: string | null }
  | { kind: "duplicate"; hold: InstantQuoteTimePick }
  | {
      kind: "change_requested";
      hold: InstantQuoteTimePick;
      duplicate: boolean;
      providerNotified: boolean;
      taskId: string | null;
    };

const DAY_MS = 24 * 60 * 60 * 1000;

async function findOpenTask(tenantId: string, conversationId: string) {
  return prisma.inboxTask.findFirst({
    where: {
      tenantId,
      referencedConversationId: conversationId,
      status: { in: ["open", "processing"] },
    },
    orderBy: { createdAt: "desc" },
    select: { id: true, metadata: true },
  });
}

async function askProvider(input: PlaceHoldInput, message: string): Promise<boolean> {
  const notify = await notifyProvider({
    tenantId: input.tenantId,
    message,
    sourceConversationId: input.conversationId,
    pendingFacts: {
      referencedConversationId: input.conversationId,
      customerActorId: input.customerActorId,
      active_customer_name: input.customerName,
      conversation_focus_customer_actor_id: input.customerActorId,
      conversation_focus_customer_name: input.customerName,
    },
  });
  if (!notify.ok) {
    logger.warn("instant_quote_hold.notify_failed", {
      tenantId: input.tenantId,
      leadId: input.leadId,
      reason: notify.reason,
    });
  }
  return notify.ok;
}

async function followThroughOnHold(
  input: PlaceHoldInput,
  holdId: string,
  ctx: { timezone: string; startIso: string; dated: string },
): Promise<{ providerNotified: boolean; taskId: string | null }> {
  const eventData: InstantQuoteTimePickedEventData = {
    tenantId: input.tenantId,
    leadId: input.leadId,
    scheduledAt: input.scheduledAt,
    label: input.label,
    holdId,
    via: input.via,
  };
  try {
    await inngest.send({
      name: INSTANT_QUOTE_TIME_PICKED_EVENT,
      id: `instant-quote-time-pick:${input.leadId}`,
      data: eventData,
    });
  } catch (err) {
    // Fail-soft: the text-back re-reads the spine before it sends.
    logger.warn("instant_quote_time_pick.emit_failed", {
      tenantId: input.tenantId,
      leadId: input.leadId,
      err: String(err),
    });
  }

  const task = await findOpenTask(input.tenantId, input.conversationId);
  if (task) {
    await recordTaskEvent({
      tenantId: input.tenantId,
      taskId: task.id,
      kind: "external_outcome",
      body: `${input.customerName} asked for ${ctx.dated}. Tentative until you confirm.`,
      metadata: { source: TIME_PICK_EVENT_SOURCE, leadId: input.leadId, startIso: ctx.startIso, holdId },
    });
    try {
      const meta = task.metadata && typeof task.metadata === "object" ? task.metadata : {};
      await prisma.inboxTask.update({
        where: { id: task.id },
        data: {
          metadata: {
            ...(meta as Record<string, unknown>),
            requestedTime: {
              scheduledAt: input.scheduledAt,
              label: input.label,
              startIso: ctx.startIso,
              holdId,
              via: input.via,
            },
          },
        },
      });
    } catch (err) {
      logger.warn("instant_quote_time_pick.task_metadata_failed", { taskId: task.id, err: String(err) });
    }
  }

  // The customer was told the business will text to confirm. Open the promise
  // so the sweeper chases it if nobody does; due before the slot or in a day.
  try {
    const startMs = wallClockToInstant(input.scheduledAt, ctx.timezone).getTime();
    await prisma.commitment.create({
      data: {
        tenantId: input.tenantId,
        customerActorId: input.customerActorId,
        conversationId: input.conversationId,
        madeBy: "village",
        content: `Text ${input.customerName} to confirm the requested time, ${ctx.dated}, from their instant quote.`,
        dueAt: new Date(Math.min(Date.now() + DAY_MS, startMs)),
        metadata: { source: TIME_PICK_EVENT_SOURCE, leadId: input.leadId, holdId },
      },
    });
  } catch (err) {
    logger.warn("instant_quote_time_pick.commitment_failed", { leadId: input.leadId, err: String(err) });
  }

  const language = await loadProviderPreferredLanguage(input.tenantId);
  const providerNotified = await askProvider(
    input,
    localizeProviderCopy("notify_instant_quote_time_pick", language, {
      name: input.customerName,
      time: language === "en" ? input.label : formatTimePickLabel(input.scheduledAt, language),
      estimate: input.estimate ? ` (${input.estimate})` : "",
    }),
  );
  return { providerNotified, taskId: task?.id ?? null };
}

async function followThroughOnChange(
  input: PlaceHoldInput,
  hold: InstantQuoteTimePick,
  ctx: { startIso: string; dated: string },
): Promise<{ providerNotified: boolean; taskId: string | null }> {
  const heldDated = formatTimePickDated(hold.scheduledAt);
  const task = await findOpenTask(input.tenantId, input.conversationId);
  if (task) {
    await recordTaskEvent({
      tenantId: input.tenantId,
      taskId: task.id,
      kind: "external_outcome",
      body:
        `${input.customerName} already has ${heldDated} held and asked for ${ctx.dated} instead. ` +
        "Nothing new is on the calendar.",
      metadata: {
        source: "instant_quote_hold_change",
        leadId: input.leadId,
        holdId: hold.holdId ?? null,
        startIso: ctx.startIso,
      },
    });
  }

  const language = await loadProviderPreferredLanguage(input.tenantId);
  const label = (scheduledAt: string, en: string) =>
    language === "en" ? en : formatTimePickLabel(scheduledAt, language);
  const providerNotified = await askProvider(
    input,
    localizeProviderCopy("notify_instant_quote_hold_change", language, {
      name: input.customerName,
      held: label(hold.scheduledAt, hold.label),
      time: label(input.scheduledAt, input.label),
    }),
  );
  return { providerNotified, taskId: task?.id ?? null };
}

/** Claim the lead's one hold (or record a change request) and follow through. */
export async function placeInstantQuoteHold(input: PlaceHoldInput): Promise<PlaceHoldResult> {
  const snapshot = await providerData.getProviderSnapshot(input.tenantId).catch(() => null);
  const timezone = await getProviderTimezone(input.tenantId, snapshot?.state ?? null);
  const startIso = wallClockToOffsetIso(input.scheduledAt, timezone);
  const dated = formatTimePickDated(input.scheduledAt);

  const claim = await claimInstantQuoteHold({
    tenantId: input.tenantId,
    leadId: input.leadId,
    conversationId: input.conversationId,
    customerActorId: input.customerActorId,
    scheduledAt: input.scheduledAt,
    label: input.label,
    startIso,
    estimate: input.estimate,
    via: input.via,
  });

  if (claim.kind === "duplicate") return claim;
  if (claim.kind === "held") {
    const done = await followThroughOnHold(input, claim.holdId, { timezone, startIso, dated });
    return { kind: "held", holdId: claim.holdId, ...done };
  }
  if (claim.duplicate) {
    // A retry of the same change: the provider was already asked once.
    return { kind: "change_requested", hold: claim.hold, duplicate: true, providerNotified: false, taskId: null };
  }
  const done = await followThroughOnChange(input, claim.hold, { startIso, dated });
  return { kind: "change_requested", hold: claim.hold, duplicate: false, ...done };
}
