// Text a customer back right after they finish a provider's instant quote:
// the estimate plus the next open times, as the business. Runs inside the
// `instant-quote-reply` Inngest function, queued by receiveStorefrontLead.
//
// Delivery reuses deliverCustomerSms. The owner's firstReplyMode picks the
// shape: group (today's path) goes into the Village + provider + customer
// group when one can be opened and falls back to 1:1 otherwise; direct sends
// one 1:1 text in the business's voice on the canonical DM thread, and the
// owner is brought in later (move-direct-chat-to-group.ts). Suppression (STOP)
// is enforced in delivery either way.

import { deliverCustomerSms } from "@/lib/delivery/deliver-customer-sms";
import {
  ensureDirectCustomerThread,
  findDirectThreadForCustomer,
} from "@/lib/delivery/direct-customer-thread";
import { findIdempotentDispatch } from "@/lib/delivery/dispatch-idempotency";
import { moveDirectChatToGroup } from "@/lib/delivery/move-direct-chat-to-group";
import {
  composeDirectInstantQuoteReply,
  composeInstantQuoteHoldFollowUp,
  composeInstantQuoteReply,
  joinServiceList,
} from "@/lib/instant-quote/compose-reply";
import {
  findRecordedTimePick,
  type InstantQuoteTimePick,
} from "@/lib/instant-quote/time-pick";
import { logger } from "@/lib/logger";
import { prisma } from "@/lib/prisma";
import * as providerData from "@/lib/provider/provider-data";
import {
  findNextOpenTimes,
  type NextOpenTime,
} from "@/lib/scheduling/next-open-times";
import { loadFirstReplyMode } from "@/lib/settings/first-reply-mode";

export const INSTANT_QUOTE_REPLY_EVENT = "comms/instant-quote.reply";

export type InstantQuoteReplyInput = {
  tenantId: string;
  /** The storefront-lead homeowner_dm that holds the customer's quiz answers. */
  conversationId: string;
  customerActorId: string;
  customerName: string;
  customerPhoneE164: string;
  /**
   * Estimate range as the customer saw it, e.g. "$450 to $585". Absent when
   * there is no price to send: the text says the request came in instead.
   */
  estimate?: string;
  /** Short service names from the quiz ("house siding", "driveway"). */
  services?: string[];
  /** Picked services with no price, which `estimate` leaves out. */
  unpricedServices?: string[];
  /** The owner prices unpriced services after a walkthrough, not by text. */
  walkthrough?: boolean;
  /** Street address from the form, named in a reply that has no price. */
  addressLine1?: string | null;
  leadId: string | null;
  idempotencyKey: string;
  /**
   * Set when this reply holds a Free plan slot (free-reply-cap.ts). A reply
   * that does not go out gives the slot back.
   */
  freeReplyLeadKey?: string;
};

export type InstantQuoteReplyResult =
  | {
      ok: true;
      messageId: string;
      duplicate: boolean;
      offeredTimes: string[];
      /** Set when the text confirmed a tentative hold on the customer's pick. */
      heldTime: string | null;
    }
  | { ok: false; reason: string };

/** One reply per lead; falls back to the inbound message id when no lead id. */
export function instantQuoteIdempotencyKey(opts: {
  leadId?: string | null;
  inboundMessageId: string;
}): string {
  return `instant-quote:${opts.leadId ?? opts.inboundMessageId}`;
}

async function loadOpenTimes(
  tenantId: string,
  state: string | null,
): Promise<NextOpenTime[]> {
  try {
    return await findNextOpenTimes(tenantId, { state });
  } catch (err) {
    // An estimate without times still beats no text at all.
    logger.warn("instant_quote_reply.open_times_failed", {
      tenantId,
      err: String(err),
    });
    return [];
  }
}

/** Follow-up for a pick that arrives after the no-pick text: one per lead. */
export function instantQuoteHoldIdempotencyKey(leadId: string): string {
  return `instant-quote-hold:${leadId}`;
}

/**
 * The 1:1 thread for a direct first reply, or null to keep the group path
 * (owner on group, or the direct thread is not safe for this customer).
 */
async function resolveDirectThread(
  input: InstantQuoteReplyInput,
): Promise<string | null> {
  if ((await loadFirstReplyMode(input.tenantId)) !== "direct") return null;
  const thread = await ensureDirectCustomerThread({
    tenantId: input.tenantId,
    customerActorId: input.customerActorId,
    customerPhoneE164: input.customerPhoneE164,
    leadId: input.leadId,
  });
  if (thread.ok) return thread.conversationId;
  logger.warn("instant_quote_reply.direct_unavailable_group_fallback", {
    tenantId: input.tenantId,
    leadId: input.leadId,
    reason: thread.reason,
  });
  return null;
}

async function loadPick(
  input: InstantQuoteReplyInput,
): Promise<InstantQuoteTimePick | null> {
  if (!input.leadId) return null;
  try {
    return await findRecordedTimePick(input.tenantId, input.leadId);
  } catch (err) {
    logger.warn("instant_quote_reply.time_pick_lookup_failed", {
      tenantId: input.tenantId,
      leadId: input.leadId,
      err: String(err),
    });
    return null;
  }
}

/**
 * Compose and send the instant quote text-back. Safe to retry. Pass the pick
 * when the caller already has it; otherwise the recorded pick (if any) is
 * read here, which also covers a pick that landed just as the wait ended.
 */
export async function sendInstantQuoteReply(
  input: InstantQuoteReplyInput,
  opts: { preferredTime?: InstantQuoteTimePick | null } = {},
): Promise<InstantQuoteReplyResult> {
  const prior = await findIdempotentDispatch(
    input.tenantId,
    input.idempotencyKey,
  );
  if (prior) {
    return {
      ok: true,
      messageId: prior.messageId,
      duplicate: true,
      offeredTimes: [],
      heldTime: null,
    };
  }

  const pick = opts.preferredTime ?? (await loadPick(input));
  const snapshot = await providerData
    .getProviderSnapshot(input.tenantId)
    .catch(() => null);
  // A held time replaces the offer, so there is no need to read the calendar.
  // Without a price the text asks what day works rather than offering times.
  const openTimes =
    pick || !input.estimate
      ? []
      : await loadOpenTimes(input.tenantId, snapshot?.state ?? null);

  const directConversationId = await resolveDirectThread(input);
  const copy = {
    customerName: input.customerName,
    businessName: snapshot?.businessName ?? null,
    estimate: input.estimate,
    openTimeLabels: openTimes.map((t) => t.label),
    services: input.services,
    unpricedServices: input.unpricedServices,
    walkthrough: input.walkthrough === true,
    heldTimeLabel: pick?.label ?? null,
    addressLine1: input.addressLine1 ?? null,
  };
  const body = directConversationId
    ? composeDirectInstantQuoteReply({
        ...copy,
        ownerFirstName: snapshot?.ownerFirstName ?? null,
      })
    : composeInstantQuoteReply(copy);

  const result = await deliverCustomerSms({
    tenantId: input.tenantId,
    phoneE164: input.customerPhoneE164,
    body,
    idempotencyKey: input.idempotencyKey,
    // The customer just asked for this; locked type, so quiet hours and the
    // provider's optional-message toggles never hold it back.
    messageType: "requestAcknowledgments",
    // Vinny's first reply: makes the lead Contacted, credited to him.
    leadActor: "vinny",
    eventKind: "status",
    ...(directConversationId ? { directConversationId } : {}),
  });

  if (!result.ok) {
    logger.warn("instant_quote_reply.not_sent", {
      tenantId: input.tenantId,
      leadId: input.leadId,
      reason: result.reason,
    });
    return { ok: false, reason: result.reason };
  }

  const offeredTimes = openTimes.map((t) => t.startIso);
  const services = joinServiceList(input.services ?? []);
  const unpriced = joinServiceList(input.unpricedServices ?? []);
  const firstLine = input.estimate
    ? `Instant quote texted to customer: ${input.estimate}${services ? ` for ${services}` : ""}.` +
      (unpriced
        ? ` Told them ${unpriced} ${input.walkthrough ? "gets priced after a walkthrough" : "gets a price by text"}.`
        : "")
    : input.walkthrough
      ? `Texted customer that their request${services ? ` for ${services}` : ""} came in and the business will set up a walkthrough to price it.`
      : `Texted customer that their request${services ? ` for ${services}` : ""} came in and the business will text a price.`;
  const quoted =
    firstLine +
    (directConversationId
      ? " Sent as one direct one-on-one text from the business (no group yet); the owner joins a group when the customer picks a time or asks for a person."
      : "");
  // Mirror on the event spine so every agent turn knows what was offered.
  await prisma.conversationEvent.create({
    data: {
      tenantId: input.tenantId,
      conversationId: input.conversationId,
      customerActorId: input.customerActorId,
      // No price went out, so this is not a quote.
      kind: input.estimate ? "quote_sent" : "status_change",
      summary: pick
        ? `${quoted} Confirmed the time they picked online, ${pick.label}, as tentatively set aside (no times offered); the business will text to confirm.`
        : openTimes.length > 0
          ? `${quoted} Offered ${openTimes.map((t) => t.label).join(" or ")}.`
          : input.estimate
            ? `${quoted} No open times offered.`
            : `${quoted} Asked what day works.`,
      metadata: {
        source: input.estimate ? "instant_quote" : "request_received",
        leadId: input.leadId,
        estimate: input.estimate ?? null,
        services: input.services ?? [],
        ...(input.unpricedServices?.length
          ? { unpricedServices: input.unpricedServices }
          : {}),
        ...(input.walkthrough ? { walkthrough: true } : {}),
        offeredTimes,
        heldTime: pick?.scheduledAt ?? null,
        holdId: pick?.holdId ?? null,
        messageId: result.messageId,
        firstReplyMode: directConversationId ? "direct" : "group",
        ...(directConversationId ? { directConversationId } : {}),
      },
    },
  });

  logger.info("instant_quote_reply.sent", {
    tenantId: input.tenantId,
    leadId: input.leadId,
    offeredTimes: offeredTimes.length,
    heldTime: Boolean(pick),
  });

  return {
    ok: true,
    messageId: result.messageId,
    duplicate: false,
    offeredTimes,
    heldTime: pick?.scheduledAt ?? null,
  };
}

export type InstantQuoteHoldFollowUpResult =
  | { ok: true; messageId: string; duplicate: boolean }
  | { ok: false; reason: string };

/**
 * A quiz pick landed after the no-pick text went out: confirm the tentative
 * hold in one short text. Idempotent per lead, so it goes out once. A hold the
 * customer made by replying to the text was already answered in that thread.
 */
export async function sendInstantQuoteHoldFollowUp(
  input: InstantQuoteReplyInput,
  pick: InstantQuoteTimePick,
): Promise<InstantQuoteHoldFollowUpResult> {
  if (!input.leadId) return { ok: false, reason: "no_lead" };
  if (pick.via === "text") return { ok: false, reason: "held_by_text" };
  const idempotencyKey = instantQuoteHoldIdempotencyKey(input.leadId);
  const prior = await findIdempotentDispatch(input.tenantId, idempotencyKey);
  if (prior) return { ok: true, messageId: prior.messageId, duplicate: true };

  // Direct first reply for this lead: a time pick is the moment the owner
  // joins, so the handoff line in the new group replaces the follow-up text.
  const direct = await findDirectThreadForCustomer({
    tenantId: input.tenantId,
    customerPhoneE164: input.customerPhoneE164,
  }).catch((err: unknown) => {
    // Unknown is treated as group: today's follow-up still goes out.
    logger.warn("instant_quote_hold.direct_lookup_failed", {
      tenantId: input.tenantId,
      leadId: input.leadId,
      err: String(err),
    });
    return null;
  });
  const directForLead =
    direct && direct.marker.leadId === input.leadId ? direct : null;
  if (directForLead?.marker.movedBy === "time_picked") {
    return {
      ok: true,
      messageId: `move-to-group:${directForLead.conversationId}`,
      duplicate: true,
    };
  }
  if (directForLead && !directForLead.marker.movedToGroupAt) {
    const moved = await moveDirectChatToGroup({
      conversationId: directForLead.conversationId,
      trigger: "time_picked",
      timeLabel: pick.label,
    });
    if (moved.status === "moved") {
      return {
        ok: true,
        messageId: `move-to-group:${directForLead.conversationId}`,
        duplicate: false,
      };
    }
  }

  const result = await deliverCustomerSms({
    tenantId: input.tenantId,
    phoneE164: input.customerPhoneE164,
    body: composeInstantQuoteHoldFollowUp({
      customerName: input.customerName,
      heldTimeLabel: pick.label,
    }),
    idempotencyKey,
    // An answer to something the customer just did, same as the first text.
    messageType: "requestAcknowledgments",
    // Vinny's first reply: makes the lead Contacted, credited to him.
    leadActor: "vinny",
    eventKind: "status",
    // No group could be opened: stay on the direct thread, as the first text did.
    ...(directForLead && !directForLead.marker.movedToGroupAt
      ? { directConversationId: directForLead.conversationId }
      : {}),
  });
  if (!result.ok) {
    logger.warn("instant_quote_hold.not_sent", {
      tenantId: input.tenantId,
      leadId: input.leadId,
      reason: result.reason,
    });
    return { ok: false, reason: result.reason };
  }

  await prisma.conversationEvent.create({
    data: {
      tenantId: input.tenantId,
      conversationId: input.conversationId,
      customerActorId: input.customerActorId,
      kind: "schedule_change",
      summary: `Texted customer that ${pick.label}, picked online, is tentatively set aside and the business will text to confirm. Told them not to pick a time by text.`,
      metadata: {
        source: "instant_quote_hold_follow_up",
        leadId: input.leadId,
        heldTime: pick.scheduledAt,
        holdId: pick.holdId ?? null,
        messageId: result.messageId,
      },
    },
  });

  return { ok: true, messageId: result.messageId, duplicate: false };
}
