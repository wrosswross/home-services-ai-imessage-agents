// Renewal moments in the cross-channel history (comms.conversation_events):
// the ask going out, each yes, no and change, and the deadline stop. Agents
// read these through the briefing, so Vinny knows where a customer's renewal
// stands on any channel. Fail-soft: a history write never blocks a text or
// an answer.

import type { ConversationEventKind, Prisma } from "@prisma/client";

import { tryNormalizePhone } from "@/lib/identity/normalize";
import { logger } from "@/lib/logger";
import { prisma } from "@/lib/prisma";

export type RenewalMoment = "ask_sent" | "reminder_sent" | "offer_sent" | "yes" | "no" | "change" | "stopped";

const KIND: Record<RenewalMoment, ConversationEventKind> = {
  ask_sent: "status_change",
  reminder_sent: "status_change",
  offer_sent: "status_change",
  yes: "status_change",
  no: "customer_inquiry",
  change: "customer_inquiry",
  stopped: "status_change",
};

/** The customer's newest active conversation with this business (or a 1:1 linked to it). */
export async function findCustomerConversation(
  tenantId: string,
  phone: string | null | undefined,
): Promise<{ conversationId: string; customerActorId: string } | null> {
  const normalized = phone ? tryNormalizePhone(phone) : null;
  if (!normalized) return null;
  const actor = await prisma.actor.findUnique({ where: { phoneE164: normalized }, select: { id: true } });
  if (!actor) return null;
  const participant = await prisma.conversationParticipant.findFirst({
    where: { actorId: actor.id, removedAt: null, conversation: { tenantId, active: true } },
    orderBy: { addedAt: "desc" },
    select: { conversationId: true },
  });
  return participant ? { conversationId: participant.conversationId, customerActorId: actor.id } : null;
}

export async function recordRenewalEvent(input: {
  tenantId: string;
  renewalId: string;
  moment: RenewalMoment;
  summary: string;
  /** Known thread (the customer's own reply); else found from the message or the phone. */
  conversationId?: string | null;
  customerActorId?: string | null;
  messageId?: string | null;
  customerPhone?: string | null;
  metadata?: Record<string, unknown>;
}): Promise<void> {
  try {
    let conversationId = input.conversationId ?? null;
    let customerActorId = input.customerActorId ?? null;
    if (!conversationId && input.messageId) {
      const message = await prisma.message.findUnique({
        where: { id: input.messageId },
        select: { conversationId: true },
      }).catch(() => null);
      conversationId = message?.conversationId ?? null;
    }
    if (!conversationId || !customerActorId) {
      const found = await findCustomerConversation(input.tenantId, input.customerPhone);
      conversationId ??= found?.conversationId ?? null;
      customerActorId ??= found?.customerActorId ?? null;
    }
    if (!conversationId) return;
    await prisma.conversationEvent.create({
      data: {
        tenantId: input.tenantId,
        conversationId,
        customerActorId,
        kind: KIND[input.moment],
        summary: input.summary.slice(0, 500),
        metadata: {
          trigger: "plan_renewal",
          renewalId: input.renewalId,
          moment: input.moment,
          ...(input.metadata ?? {}),
        } as Prisma.InputJsonValue,
      },
    });
  } catch (err) {
    logger.warn("plan_renewal.event_failed", {
      renewalId: input.renewalId,
      moment: input.moment,
      err: err instanceof Error ? err.message : String(err),
    });
  }
}
