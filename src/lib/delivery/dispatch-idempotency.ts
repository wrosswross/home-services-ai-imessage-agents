// Shared dedupe for proactive customer sends.
//
// Both the 1:1 path (dispatchToCustomer) and the group path
// (notifyCustomerBooking) record a marker ConversationEvent keyed by the
// caller's idempotency key, so a retried webhook or a re-clicked "Accept" in the
// dashboard cannot text the customer twice.

import { prisma } from "@/lib/prisma";

export type DispatchRecord = {
  channel: "sms" | "email";
  messageId: string;
};

type DispatchMetadata = {
  dispatchIdempotencyKey?: string;
  channel?: "sms" | "email";
  messageId?: string;
};

/** Return the prior dispatch for this key, or null when it has not run yet. */
export async function findIdempotentDispatch(
  tenantId: string,
  idempotencyKey: string,
): Promise<DispatchRecord | null> {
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

  const meta = existing.metadata as DispatchMetadata;
  if (meta.messageId && meta.channel) {
    return { channel: meta.channel, messageId: meta.messageId };
  }

  return null;
}

/** Mark this idempotency key as delivered so later retries short-circuit. */
export async function recordIdempotentDispatch(opts: {
  tenantId: string;
  conversationId: string;
  customerActorId: string | null;
  idempotencyKey: string;
  channel: "sms" | "email";
  messageId: string;
}): Promise<void> {
  await prisma.conversationEvent.create({
    data: {
      tenantId: opts.tenantId,
      conversationId: opts.conversationId,
      customerActorId: opts.customerActorId,
      kind: "status_change",
      summary: "Customer message dispatched",
      metadata: {
        dispatchIdempotencyKey: opts.idempotencyKey,
        channel: opts.channel,
        messageId: opts.messageId,
      },
    },
  });
}
