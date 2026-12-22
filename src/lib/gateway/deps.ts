// Production wiring for the gateway: Prisma store, the owner's settings,
// Village's bookings, Inngest for timed delivery, and the two channels.

import { inngest } from "@/inngest/client";
import { createInboxTask } from "@/lib/inbox/create-inbox-task";
import { logger } from "@/lib/logger";
import { loadAndResolveSend, resolvedChannelsInclude } from "@/lib/messaging/gate-customer-send";
import { prisma } from "@/lib/prisma";
import { getProviderSnapshot } from "@/lib/provider/provider-data";
import { ensureProviderPreferences } from "@/lib/provider/provider-preferences";
import { getProviderTimezone } from "@/lib/scheduling/timezone";
import { quietWindowFor } from "@/lib/gateway/quiet-hours";
import { checkBookingRecipient } from "@/lib/gateway/recipient";
import type { GatewayDeps } from "@/lib/gateway/send-to-customer";
import { prismaGatewayStore } from "@/lib/gateway/store";
import { sendDocumentTransport, sendEmailTransport, sendSmsTransport } from "@/lib/gateway/transport";

export const GATEWAY_SEND_DUE_EVENT = "comms/gateway.send.due";

const HELD_WHY: Record<string, string> = {
  recipient_mismatch: "it was about another customer's job",
  daily_cap: "they already got 3 automated messages today",
};

export const gatewayDeps: GatewayDeps = {
  store: prismaGatewayStore,
  resolveSettings: async (input) => {
    const decision = await loadAndResolveSend({
      tenantId: input.tenantId,
      messageType: input.messageType,
      customerId: input.customerId,
      bookingId: input.bookingId,
      now: input.now,
      customer: { phone: input.phone, email: input.email },
    });
    if (decision.outcome === "block") return { outcome: "block", reason: decision.reason };
    // The owner may allow a message by email only (or text only).
    if (!resolvedChannelsInclude(decision, input.channel === "sms" ? "text" : "email")) {
      return { outcome: "block", reason: "no_channel" };
    }
    if (decision.outcome === "defer") {
      return { outcome: "defer", sendAt: decision.sendAt, reason: decision.reason };
    }
    return { outcome: "send" };
  },
  checkRecipient: checkBookingRecipient,
  quietWindow: async (tenantId) => {
    // The provider's state picks their zone when no quiet-hours zone is set;
    // without it everyone would get New York hours.
    const [prefs, snapshot] = await Promise.all([
      ensureProviderPreferences(tenantId),
      getProviderSnapshot(tenantId).catch(() => null),
    ]);
    const timezone = await getProviderTimezone(tenantId, snapshot?.state ?? null);
    return quietWindowFor({
      timezone,
      ownerStart: prefs.quietHoursStart,
      ownerEnd: prefs.quietHoursEnd,
      ownerTimezone: prefs.quietHoursTimezone,
    });
  },
  scheduleDelivery: async (sendId, sendAt) => {
    await inngest.send({
      id: `gateway-send:${sendId}:${sendAt.toISOString()}`,
      name: GATEWAY_SEND_DUE_EVENT,
      data: { sendId, sendAt: sendAt.toISOString() },
    });
  },
  transport: (channel, input) =>
    input.document
      ? sendDocumentTransport({ ...input, channel })
      : channel === "email"
        ? sendEmailTransport(input)
        : sendSmsTransport(input),
  alertHeld: async (row, why) => {
    const reason = why.startsWith("content_guard")
      ? "it had internal wording in it"
      : (HELD_WHY[why] ?? why);
    // The customer's thread when the send had one, else the owner's own thread,
    // so a held message never goes unseen.
    const conversationId =
      row.conversationId ??
      (
        await prisma.conversation.findFirst({
          where: { tenantId: row.tenantId, mode: "provider_dm", active: true },
          orderBy: { lastInboundAt: "desc" },
          select: { id: true },
        })
      )?.id ??
      null;
    if (!conversationId) {
      logger.warn("gateway.held_without_conversation", { sendId: row.id, why });
      return;
    }
    await createInboxTask({
      tenantId: row.tenantId,
      // Its own kind, so it never overwrites a pending invoice approval.
      kind: "held_message",
      title: "A message to a customer is on hold",
      preview: `Held because ${reason}: "${row.body.slice(0, 300)}"`,
      referencedConversationId: conversationId,
      subjectActorId: row.customerActorId,
      metadata: { gatewaySendId: row.id, heldReason: why, recipient: row.recipient },
      alsoWriteConversationEvent: false,
    });
  },
  now: () => new Date(),
};
