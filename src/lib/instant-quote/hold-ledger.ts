// One tentative hold per instant quote lead, whichever way the customer picks
// (the quiz on the booking page, or a reply to the quote text).
//
// claimInstantQuoteHold is the only writer of hold rows. It runs under a
// per-lead advisory lock, so a quiz pick and a text reply landing together
// cannot both become holds: the first one wins, the same time again is a
// no-op, and a different time is recorded as a change request for the
// provider (never a second hold, so never a second calendar entry).

import { prisma } from "@/lib/prisma";
import {
  HOLD_CHANGE_EVENT_SOURCE,
  TIME_PICK_EVENT_SOURCE,
  findRecordedTimePick,
  formatTimePickDated,
  isSameTimePick,
  type InstantQuoteHoldVia,
  type InstantQuoteTimePick,
} from "@/lib/instant-quote/time-pick";

export type ClaimHoldInput = {
  tenantId: string;
  leadId: string;
  /** The storefront-lead thread and customer the hold belongs to. */
  conversationId: string;
  customerActorId: string;
  scheduledAt: string;
  label: string;
  /** Offset ISO in the provider's zone, the shape send_calendar_invite takes. */
  startIso: string;
  estimate: string | null;
  via: InstantQuoteHoldVia;
};

export type ClaimHoldResult =
  | { kind: "held"; holdId: string }
  | { kind: "duplicate"; hold: InstantQuoteTimePick }
  | {
      kind: "change_requested";
      hold: InstantQuoteTimePick;
      changeId: string;
      /** True when this exact change was already recorded (a retry). */
      duplicate: boolean;
    };

const viaPhrase = (via: InstantQuoteHoldVia) =>
  via === "text" ? "by text" : "from their instant quote";

/** Record the lead's hold, or the change request when it already has one. */
export async function claimInstantQuoteHold(input: ClaimHoldInput): Promise<ClaimHoldResult> {
  const dated = formatTimePickDated(input.scheduledAt);
  return prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`instant-quote-hold:${input.leadId}`}))`;

    const hold = await findRecordedTimePick(input.tenantId, input.leadId, tx);
    if (!hold) {
      const row = await tx.conversationEvent.create({
        data: {
          tenantId: input.tenantId,
          conversationId: input.conversationId,
          customerActorId: input.customerActorId,
          kind: "schedule_change",
          summary:
            `Customer requested ${dated} (startIso ${input.startIso}) ${viaPhrase(input.via)}` +
            `${input.estimate ? ` (${input.estimate})` : ""}. Tentative: not on the calendar until the provider confirms.`,
          metadata: {
            source: TIME_PICK_EVENT_SOURCE,
            leadId: input.leadId,
            scheduledAt: input.scheduledAt,
            label: input.label,
            startIso: input.startIso,
            estimate: input.estimate,
            via: input.via,
          },
        },
        select: { id: true },
      });
      return { kind: "held", holdId: row.id };
    }

    if (isSameTimePick(hold, input)) return { kind: "duplicate", hold };

    const prior = await tx.conversationEvent.findFirst({
      where: {
        tenantId: input.tenantId,
        AND: [
          { metadata: { path: ["source"], equals: HOLD_CHANGE_EVENT_SOURCE } },
          { metadata: { path: ["leadId"], equals: input.leadId } },
          { metadata: { path: ["scheduledAt"], equals: input.scheduledAt } },
        ],
      },
      select: { id: true },
    });
    if (prior) return { kind: "change_requested", hold, changeId: prior.id, duplicate: true };

    const row = await tx.conversationEvent.create({
      data: {
        tenantId: input.tenantId,
        conversationId: input.conversationId,
        customerActorId: input.customerActorId,
        kind: "schedule_change",
        summary:
          `Customer already has ${formatTimePickDated(hold.scheduledAt)} held for this instant quote ` +
          `and asked ${viaPhrase(input.via)} for ${dated} (startIso ${input.startIso}) instead. ` +
          "Change request only: nothing new is on the calendar. Move the existing hold or keep it; never book both.",
        metadata: {
          source: HOLD_CHANGE_EVENT_SOURCE,
          leadId: input.leadId,
          holdId: hold.holdId ?? null,
          heldScheduledAt: hold.scheduledAt,
          scheduledAt: input.scheduledAt,
          label: input.label,
          startIso: input.startIso,
          via: input.via,
        },
      },
      select: { id: true },
    });
    return { kind: "change_requested", hold, changeId: row.id, duplicate: false };
  });
}

/** How long after an instant quote a customer's text reply still ties to it. */
const INSTANT_QUOTE_REPLY_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

export type InstantQuoteLeadRef = {
  leadId: string;
  /** The storefront-lead thread holding the quiz answers. */
  conversationId: string;
  estimate: string | null;
};

/**
 * The customer's latest instant quote lead with this provider, read from the
 * quote text or the hold (whichever is newer), or null. Lets a text reply find
 * the lead it answers without trusting anything the model says.
 */
export async function findLatestInstantQuoteLead(
  tenantId: string,
  customerActorId: string,
  now: Date = new Date(),
): Promise<InstantQuoteLeadRef | null> {
  const row = await prisma.conversationEvent.findFirst({
    where: {
      tenantId,
      customerActorId,
      createdAt: { gte: new Date(now.getTime() - INSTANT_QUOTE_REPLY_WINDOW_MS) },
      OR: [
        { metadata: { path: ["source"], equals: "instant_quote" } },
        { metadata: { path: ["source"], equals: TIME_PICK_EVENT_SOURCE } },
      ],
    },
    orderBy: { createdAt: "desc" },
    select: { conversationId: true, metadata: true },
  });
  const meta = (row?.metadata ?? null) as Record<string, unknown> | null;
  if (!row?.conversationId || !meta || typeof meta.leadId !== "string") return null;
  return {
    leadId: meta.leadId,
    conversationId: row.conversationId,
    estimate: typeof meta.estimate === "string" ? meta.estimate : null,
  };
}
