// A customer picked a time at the end of their instant quote (village's
// POST /api/forms/public/submit/preferred-time hands it here). The pick goes
// through the lead's one-hold ledger (place-hold.ts):
//
// - No hold yet: it becomes the hold, the waiting text-back wakes and confirms
//   it instead of offering times, and the provider is asked to confirm.
// - Same time again: nothing.
// - The lead already has a different hold (the customer replied to the quote
//   text with a time first): no second hold. The provider gets a change
//   request, and the customer is told the existing time stands until then.

import { deliverCustomerSms } from "@/lib/delivery/deliver-customer-sms";
import { tryNormalizePhone } from "@/lib/identity/normalize";
import { storefrontLeadBlooioSid } from "@/lib/inbox/record-storefront-lead";
import { composeInstantQuoteHoldChangeReply } from "@/lib/instant-quote/compose-reply";
import { placeInstantQuoteHold } from "@/lib/instant-quote/place-hold";
import type { InstantQuoteTimePick } from "@/lib/instant-quote/time-pick";
import { logger } from "@/lib/logger";
import { prisma } from "@/lib/prisma";

export type ReceiveTimePickInput = {
  tenantId: string;
  leadId: string;
  /** Wall-clock ISO, the value village's booking flow uses for scheduledAt. */
  scheduledAt: string;
  /** "Tuesday at 9 AM". */
  label: string;
  customerName: string;
  customerPhone?: string | null;
  /** "$450 to $585". */
  estimate?: string | null;
  /** The time is for a walkthrough: the owner prices the job after seeing it. */
  walkthrough?: boolean;
};

/**
 * The note in parentheses after the time in the owner's text and the event
 * log: the estimate, and that the visit is a walkthrough when it is one.
 */
function pickNote(
  input: Pick<ReceiveTimePickInput, "estimate" | "walkthrough">,
): string | null {
  const estimate = input.estimate?.trim() || null;
  if (!input.walkthrough) return estimate;
  return estimate
    ? `${estimate}, walkthrough first`
    : "walkthrough to price the job";
}

export type ReceiveTimePickResult =
  | {
      ok: true;
      duplicate: boolean;
      providerNotified: boolean;
      taskId: string | null;
      /** Set when the lead already had a different hold: nothing new was held. */
      changeRequested?: boolean;
      /** The hold that stands for this lead. */
      heldTime?: { scheduledAt: string; label: string };
    }
  | { ok: false; reason: string };

async function findCustomerThread(tenantId: string, phoneE164: string | null) {
  if (!phoneE164) return null;
  const actor = await prisma.actor.findUnique({
    where: { phoneE164 },
    select: { id: true },
  });
  if (!actor) return null;
  const conversation = await prisma.conversation.findUnique({
    where: { blooioSid: storefrontLeadBlooioSid(tenantId, actor.id) },
    select: { id: true, tenantId: true },
  });
  if (!conversation || conversation.tenantId !== tenantId) return null;
  return { conversationId: conversation.id, customerActorId: actor.id };
}

/** One text per (lead, requested time), so a retried pick never re-texts. */
export function instantQuoteHoldChangeIdempotencyKey(
  leadId: string,
  scheduledAt: string,
): string {
  return `instant-quote-hold-change:${leadId}:${new Date(scheduledAt).toISOString()}`;
}

async function tellCustomerTheHoldStands(
  input: ReceiveTimePickInput,
  phoneE164: string,
  hold: InstantQuoteTimePick,
): Promise<void> {
  const result = await deliverCustomerSms({
    tenantId: input.tenantId,
    phoneE164,
    body: composeInstantQuoteHoldChangeReply({
      customerName: input.customerName,
      heldTimeLabel: hold.label,
      requestedTimeLabel: input.label,
    }),
    idempotencyKey: instantQuoteHoldChangeIdempotencyKey(
      input.leadId,
      input.scheduledAt,
    ),
    // An answer to something the customer just did, same as the quote text.
    messageType: "requestAcknowledgments",
    eventKind: "status",
    leadActor: "vinny",
  });
  if (!result.ok) {
    logger.warn("instant_quote_hold_change.customer_not_texted", {
      tenantId: input.tenantId,
      leadId: input.leadId,
      reason: result.reason,
    });
  }
}

/** Route a quiz time pick through the lead's one-hold ledger. */
export async function receiveInstantQuoteTimePick(
  input: ReceiveTimePickInput,
): Promise<ReceiveTimePickResult> {
  const phoneE164 = input.customerPhone
    ? tryNormalizePhone(input.customerPhone)
    : null;
  const thread = await findCustomerThread(input.tenantId, phoneE164);
  if (!thread || !phoneE164)
    return { ok: false, reason: "conversation_not_found" };

  const placed = await placeInstantQuoteHold({
    tenantId: input.tenantId,
    leadId: input.leadId,
    scheduledAt: input.scheduledAt,
    label: input.label,
    via: "form",
    customerName: input.customerName.trim() || "The customer",
    estimate: pickNote(input),
    ...thread,
  });

  if (placed.kind === "duplicate") {
    return {
      ok: true,
      duplicate: true,
      providerNotified: false,
      taskId: null,
      heldTime: {
        scheduledAt: placed.hold.scheduledAt,
        label: placed.hold.label,
      },
    };
  }
  if (placed.kind === "held") {
    return {
      ok: true,
      duplicate: false,
      providerNotified: placed.providerNotified,
      taskId: placed.taskId,
      heldTime: { scheduledAt: input.scheduledAt, label: input.label },
    };
  }

  if (!placed.duplicate)
    await tellCustomerTheHoldStands(input, phoneE164, placed.hold);
  return {
    ok: true,
    duplicate: placed.duplicate,
    providerNotified: placed.providerNotified,
    taskId: placed.taskId,
    changeRequested: true,
    heldTime: {
      scheduledAt: placed.hold.scheduledAt,
      label: placed.hold.label,
    },
  };
}
