// Moving a customer from a direct one-on-one chat (firstReplyMode=direct) into
// a group with the owner. Reuses the same find-or-create group helper every
// group-first send uses (resolveCustomerCoordinationSmsTarget), with one short
// handoff line as the first bubble instead of the Village intro, because the
// customer already knows who is texting them.
//
// Triggers: the customer picks or confirms a time (request_quoted_time, a late
// quiz pick), asks for a person (request_callback), or the owner asks to be
// added (add_me_to_customer_chat). When the group cannot be opened (no owner
// cell, the customer's phone cannot join a group, Blooio refuses) the chat
// stays one-on-one and the caller's usual owner relay (Needs You task + text)
// carries on, same as today.

import {
  resolveCustomerCoordinationSmsTarget,
  resolveProviderPhone,
  sendTextToCustomerTarget,
} from "@/lib/delivery/customer-provider-group";
import {
  loadDirectThreadMarker,
  writeDirectThreadMarker,
} from "@/lib/delivery/direct-customer-thread";
import {
  composeMoveToGroupLine,
  type MoveToGroupTrigger,
} from "@/lib/instant-quote/compose-reply";
import { logger } from "@/lib/logger";
import { prisma } from "@/lib/prisma";

export type BringOwnerResult =
  | { status: "moved"; groupConversationId: string | null; line: string; ownerName: string }
  | { status: "already_moved"; groupConversationId: string | null; ownerName: string | null }
  | { status: "not_direct" }
  | { status: "group_unavailable"; reason: string; ownerName: string };

const TRIGGER_TEXT: Record<MoveToGroupTrigger, string> = {
  time_picked: "the customer picked a time",
  customer_asked_for_person: "the customer asked for a person",
  owner_asked: "the owner asked to be added",
};

async function persistHandoffMessage(opts: {
  tenantId: string;
  conversationId: string;
  body: string;
  messageSid: string | null;
}): Promise<void> {
  const message = await prisma.message.create({
    data: {
      conversationId: opts.conversationId,
      channel: "sms",
      direction: "outbound",
      authorActorId: null,
      status: "sent",
      body: opts.body,
      blooioMessageSid: opts.messageSid,
      toolCalls: [],
    },
    select: { id: true },
  });
  if (opts.messageSid) {
    await prisma.transportLedger.create({
      data: {
        tenantId: opts.tenantId,
        messageId: message.id,
        channel: "sms",
        direction: "outbound",
        provider: "blooio",
        costMicros: BigInt(0),
        externalId: opts.messageSid,
      },
    });
  }
  await prisma.conversation.update({
    where: { id: opts.conversationId },
    data: { lastOutboundAt: new Date() },
  });
}

/**
 * Open (or reuse) the Village + owner + customer group and post the one-line
 * handoff. Mirrors the outcome on the event spine either way.
 */
export async function bringOwnerIntoGroup(opts: {
  tenantId: string;
  customerActorId: string;
  customerPhoneE164: string;
  trigger: MoveToGroupTrigger;
  timeLabel?: string | null;
  /** The 1:1 thread the customer was on, for the spine and logs. */
  sourceConversationId: string;
  idempotencyKey: string;
}): Promise<Exclude<BringOwnerResult, { status: "already_moved" } | { status: "not_direct" }>> {
  const provider = await resolveProviderPhone(opts.tenantId);
  const ownerName = provider.ownerFirstName ?? provider.businessName ?? "the owner";
  const line = composeMoveToGroupLine({
    trigger: opts.trigger,
    ownerFirstName: provider.ownerFirstName,
    businessName: provider.businessName,
    timeLabel: opts.timeLabel,
  });

  const fail = async (reason: string) => {
    logger.warn("move_to_group.unavailable", {
      tenantId: opts.tenantId,
      conversationId: opts.sourceConversationId,
      trigger: opts.trigger,
      reason,
    });
    await prisma.conversationEvent.create({
      data: {
        tenantId: opts.tenantId,
        conversationId: opts.sourceConversationId,
        customerActorId: opts.customerActorId,
        kind: "status_change",
        summary:
          `Tried to add ${ownerName} to a group text with the customer (${TRIGGER_TEXT[opts.trigger]}), ` +
          `but the group could not be opened (${reason}). Still one-on-one; the owner is kept in the loop by relay.`,
        metadata: {
          source: "first_reply_move_to_group_failed",
          trigger: opts.trigger,
          reason,
          directConversationId: opts.sourceConversationId,
        },
      },
    });
    return { status: "group_unavailable" as const, reason, ownerName };
  };

  const target = await resolveCustomerCoordinationSmsTarget({
    tenantId: opts.tenantId,
    customerPhoneE164: opts.customerPhoneE164,
    opener: line,
  });
  if (!target) return fail("no_sms_route");
  if (!target.isGroup) return fail(target.fallbackReason ?? "group_create_failed");
  // A local-only group has no Blooio room; sending would go 1:1 to the customer.
  if (target.pendingOpener) return fail("group_pending");

  let messageSid: string | null = null;
  if (!target.created) {
    // An existing group: the handoff line goes in as a normal bubble.
    const sent = await sendTextToCustomerTarget(target, line, {
      idempotencyKey: opts.idempotencyKey,
    });
    if (!sent.ok) return fail(sent.error ?? "group_send_failed");
    messageSid = sent.messageSid || null;
  }

  if (target.conversationId) {
    await persistHandoffMessage({
      tenantId: opts.tenantId,
      conversationId: target.conversationId,
      body: line,
      messageSid,
    });
  }

  await prisma.conversationEvent.create({
    data: {
      tenantId: opts.tenantId,
      conversationId: target.conversationId ?? opts.sourceConversationId,
      customerActorId: opts.customerActorId,
      kind: "status_change",
      summary:
        `Moved the customer from a one-on-one text into a group text with ${ownerName} ` +
        `(${TRIGGER_TEXT[opts.trigger]}). Customer saw: "${line}"`,
      metadata: {
        source: "first_reply_moved_to_group",
        trigger: opts.trigger,
        directConversationId: opts.sourceConversationId,
        groupConversationId: target.conversationId,
        createdGroup: target.created === true,
        ...(opts.timeLabel ? { timeLabel: opts.timeLabel } : {}),
      },
    },
  });

  logger.info("move_to_group.moved", {
    tenantId: opts.tenantId,
    conversationId: opts.sourceConversationId,
    groupConversationId: target.conversationId,
    trigger: opts.trigger,
    createdGroup: target.created === true,
  });
  return { status: "moved", groupConversationId: target.conversationId, line, ownerName };
}

/**
 * Move a direct-first-reply thread into a group with the owner. A no-op for a
 * thread that was never direct or has already moved, so every trigger can call
 * it without checking first.
 */
export async function moveDirectChatToGroup(opts: {
  conversationId: string;
  trigger: MoveToGroupTrigger;
  timeLabel?: string | null;
}): Promise<BringOwnerResult> {
  const marker = await loadDirectThreadMarker(opts.conversationId);
  if (!marker) return { status: "not_direct" };
  if (marker.movedToGroupAt) {
    return {
      status: "already_moved",
      groupConversationId: marker.groupConversationId ?? null,
      ownerName: null,
    };
  }

  const result = await bringOwnerIntoGroup({
    tenantId: marker.tenantId,
    customerActorId: marker.customerActorId,
    customerPhoneE164: marker.customerPhoneE164,
    trigger: opts.trigger,
    timeLabel: opts.timeLabel,
    sourceConversationId: opts.conversationId,
    idempotencyKey: `move-to-group:${opts.conversationId}:${marker.startedAt}`,
  });

  if (result.status === "moved") {
    await writeDirectThreadMarker(opts.conversationId, {
      ...marker,
      movedToGroupAt: new Date().toISOString(),
      groupConversationId: result.groupConversationId,
      movedBy: opts.trigger,
    });
  }
  return result;
}

/** One line for an agent tool result, so the agent tells the customer the right thing. */
export function describeMoveForAgent(result: BringOwnerResult): string {
  switch (result.status) {
    case "moved":
      return (
        ` ${result.ownerName} was just added: Village opened a group text with the customer and ${result.ownerName} ` +
        `and posted "${result.line}". In this one-on-one thread, reply in one short line that ${result.ownerName} ` +
        "will pick it up in the group text."
      );
    case "already_moved":
      return " The customer is already in a group text with the owner; point them there if it helps.";
    case "group_unavailable":
      return ` A group text with ${result.ownerName} could not be opened, so this stays one-on-one and the owner is kept in the loop.`;
    case "not_direct":
      return "";
  }
}
