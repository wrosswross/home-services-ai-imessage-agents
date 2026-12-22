// Server-side customer dispatch: shared by relay_to_customer and other proactive sends.
// Reply-only at the agent-tool layer; delivery happens here, not via send_sms/send_email tools.
//
// Attributed customer SMS prefers the shared
// Village + provider + customer room (resolveCustomerCoordinationSmsTarget).
// homeowner_dm is intake-only until attribution; cold-start 1:1 remains the
// documented fallback when a group cannot be created.

import {
  sendOutboundEmail,
} from "@/lib/channels/agentmail/outbound";
import {
  resolveCustomerCoordinationSmsTarget,
  sendTextToCustomerTarget,
  type CustomerSmsChatTarget,
} from "@/lib/delivery/customer-provider-group";
import type { CustomerStatusEvent } from "@/lib/delivery/customer-status-sms";
import {
  findIdempotentDispatch,
  recordIdempotentDispatch,
} from "@/lib/delivery/dispatch-idempotency";
import { isEvalMode } from "@/lib/delivery/is-eval-mode";
import { blooioSendSmsPreferLinkPreview } from "@/lib/delivery/sms-link-preview";
import { getSmsSenderAddress } from "@/lib/delivery/sms-sender";
import { getCustomerReachability } from "@/lib/memory/reachability";
import { queueLeadActivity } from "@/lib/leads/lead-activity";
import { logger } from "@/lib/logger";
import { prisma } from "@/lib/prisma";
import { stripEmDashes } from "@/agents/shared/strip-em-dashes";
import type { CustomerCommunicationCatalogId } from "@/lib/provider/customer-communication-policy";
import {
  enqueueDeferredSms,
  loadAndResolveSend,
  logChannelSkipped,
  resolvedChannelsInclude,
} from "@/lib/messaging/gate-customer-send";

export type DispatchToCustomerResult =
  | { ok: true; channel: "sms" | "email"; messageId: string; queued?: boolean; sendAt?: string }
  | { ok: false; reason: string };

type DispatchOpts = {
  tenantId: string;
  customerActorId: string;
  body: string;
  channelPreference?: "sms" | "email";
  idempotencyKey: string;
  subject?: string;
  eventKind?: CustomerStatusEvent;
  messageType?: CustomerCommunicationCatalogId;
  customerId?: string | null;
  bookingId?: string | null;
  customerPhone?: string | null;
  customerEmail?: string | null;
  existingQueueItemId?: string | null;
  /** Review ask this send carries; kept on a deferred queue item. */
  reviewRequestId?: string | null;
  /**
   * Send one-on-one on this canonical DM thread instead of group-first
   * (firstReplyMode=direct; see direct-customer-thread.ts).
   */
  directConversationId?: string | null;
  /** Whose words these are, for the customer's lead. Default the owner. */
  leadActor?: "owner" | "vinny";
};

function pickChannel(
  reach: Awaited<ReturnType<typeof getCustomerReachability>>,
  preference?: "sms" | "email",
): "sms" | "email" | null {
  if (preference && reach.channels.includes(preference)) {
    return preference;
  }
  if (reach.channels.includes("sms")) return "sms";
  if (reach.channels.includes("email")) return "email";
  return null;
}

/**
 * Cold-start a 1:1 homeowner_dm when group-first resolution cannot open a
 * shared room. Documented fallback only; not the default attributed surface.
 */
async function ensureCustomerConversation(opts: {
  tenantId: string;
  customerActorId: string;
  channel: "sms" | "email";
  phoneE164?: string | null;
  email?: string | null;
}): Promise<string> {
  const created = await prisma.conversation.create({
    data: {
      tenantId: opts.tenantId,
      mode: "homeowner_dm",
      channels: [opts.channel],
      primaryChannel: opts.channel,
      active: true,
    },
    select: { id: true },
  });

  await prisma.conversationParticipant.create({
    data: {
      conversationId: created.id,
      actorId: opts.customerActorId,
      role: "homeowner",
      phoneE164: opts.channel === "sms" ? opts.phoneE164 ?? null : null,
      email: opts.channel === "email" ? opts.email ?? null : null,
    },
  });

  return created.id;
}

/** Deliver an outbound message to a customer on the best available channel. */
export async function dispatchToCustomer(
  opts: DispatchOpts,
): Promise<DispatchToCustomerResult> {
  // Enforce no-em-dash policy for all agent-originated customer copy.
  opts = { ...opts, body: stripEmDashes(opts.body) };
  const cached = await findIdempotentDispatch(opts.tenantId, opts.idempotencyKey);
  if (cached) return { ok: true, ...cached };

  const result = await dispatchNew(opts);
  // A text that went out is a reply on the customer's lead
  // (Contacted). A deferred one is reported when the queue sends it. Only
  // texts tagged as Vinny's (a first reply, a quote nudge) count as his;
  // quotes, invoices, reminders and relays are the owner's.
  if (result.ok && result.channel === "sms" && !result.queued) {
    await queueLeadActivity({
      tenantId: opts.tenantId,
      customerActorId: opts.customerActorId,
      phoneE164: opts.customerPhone ?? null,
      items: [
        {
          direction: "outbound",
          by: opts.leadActor ?? "owner",
          text: opts.body,
          at: new Date().toISOString(),
          key: `dispatch:${opts.idempotencyKey}`,
        },
      ],
    });
  }
  return result;
}

async function dispatchNew(opts: DispatchOpts): Promise<DispatchToCustomerResult> {

  const reach = await getCustomerReachability(opts.tenantId, opts.customerActorId);
  const channel = pickChannel(reach, opts.channelPreference);

  if (!channel) {
    return { ok: false, reason: "customer_unreachable" };
  }

  if (opts.messageType) {
    const decision = await loadAndResolveSend({
      tenantId: opts.tenantId,
      messageType: opts.messageType,
      customerId: opts.customerId,
      bookingId: opts.bookingId,
      customer: {
        phone: opts.customerPhone ?? reach.smsPhoneE164,
        email: opts.customerEmail,
      },
    });
    const wanted: "text" | "email" = channel === "sms" ? "text" : "email";
    if (decision.outcome === "block") {
      return { ok: false, reason: decision.reason };
    }
    if (!resolvedChannelsInclude(decision, wanted)) {
      logChannelSkipped(decision, wanted);
      return { ok: false, reason: "no_channel" };
    }
    if (decision.outcome === "defer") {
      if (channel === "sms") {
        const phone = opts.customerPhone ?? reach.smsPhoneE164;
        if (!phone) return { ok: false, reason: "customer_unreachable" };
        const queued = await enqueueDeferredSms({
          tenantId: opts.tenantId,
          messageType: opts.messageType,
          body: opts.body,
          phoneE164: phone,
          sendAt: decision.sendAt,
          customerId: decision.customerId,
          bookingId: decision.bookingId,
          conversationId: reach.smsConversationId,
          existingQueueItemId: opts.existingQueueItemId,
          reviewRequestId: opts.reviewRequestId,
        });
        return {
          ok: true,
          channel: "sms",
          messageId: queued.queueItemId,
          queued: true,
          sendAt: decision.sendAt.toISOString(),
        };
      }
      // Email deferral is honoured inside sendOutboundEmail.
    }
  }

  if (channel === "sms") {
    if (opts.directConversationId) {
      return dispatchSmsDirect(opts, reach, opts.directConversationId);
    }
    return dispatchSmsGroupFirst(opts, reach);
  }

  // Email: prefer an existing thread; otherwise cold-start one.
  let conversationId = reach.emailConversationId;
  if (!conversationId) {
    const customerActor = await prisma.actor.findUnique({
      where: { id: opts.customerActorId },
      select: { email: true },
    });
    conversationId = await ensureCustomerConversation({
      tenantId: opts.tenantId,
      customerActorId: opts.customerActorId,
      channel: "email",
      email: customerActor?.email ?? null,
    });
  }

  if (isEvalMode()) {
    return persistEvalMessage(opts, conversationId, "email");
  }

  return dispatchEmail(opts, conversationId);
}

async function dispatchSmsGroupFirst(
  opts: DispatchOpts,
  reach: Awaited<ReturnType<typeof getCustomerReachability>>,
): Promise<DispatchToCustomerResult> {
  const customerActor = await prisma.actor.findUnique({
    where: { id: opts.customerActorId },
    select: { phoneE164: true },
  });
  const phoneE164 = reach.smsPhoneE164 ?? customerActor?.phoneE164 ?? null;

  // Prefer the shared room when we have a customer phone to coordinate with.
  if (phoneE164) {
    const target = await resolveCustomerCoordinationSmsTarget({
      tenantId: opts.tenantId,
      customerPhoneE164: phoneE164,
      eventKind: opts.eventKind,
    });

    if (target?.isGroup) {
      if (isEvalMode()) {
        const conversationId =
          target.conversationId ??
          reach.smsConversationId ??
          (await ensureCustomerConversation({
            tenantId: opts.tenantId,
            customerActorId: opts.customerActorId,
            channel: "sms",
            phoneE164,
          }));
        return persistEvalMessage(opts, conversationId, "sms");
      }
      return dispatchSmsToGroup(opts, target);
    }

    if (target?.fallbackReason === "provider_phone_missing") {
      logger.error("dispatch_to_customer.group_unavailable_provider_phone", {
        tenantId: opts.tenantId,
        customerActorId: opts.customerActorId,
        reason: target.fallbackReason,
      });
    } else if (target?.fallbackReason) {
      logger.warn("dispatch_to_customer.group_fallback_1to1", {
        tenantId: opts.tenantId,
        customerActorId: opts.customerActorId,
        reason: target.fallbackReason,
      });
    }
  }

  // Documented fallback: existing homeowner_dm or cold-start 1:1.
  let conversationId = reach.smsConversationId;
  if (!conversationId) {
    conversationId = await ensureCustomerConversation({
      tenantId: opts.tenantId,
      customerActorId: opts.customerActorId,
      channel: "sms",
      phoneE164,
    });
  }

  if (isEvalMode()) {
    return persistEvalMessage(opts, conversationId, "sms");
  }

  return dispatchSms(opts, conversationId, phoneE164);
}

/** One-on-one on a thread the caller already keyed with dmConversationSid(). */
async function dispatchSmsDirect(
  opts: DispatchOpts,
  reach: Awaited<ReturnType<typeof getCustomerReachability>>,
  conversationId: string,
): Promise<DispatchToCustomerResult> {
  const phoneE164 = opts.customerPhone ?? reach.smsPhoneE164 ?? null;
  if (isEvalMode()) {
    return persistEvalMessage(opts, conversationId, "sms");
  }
  return dispatchSms(opts, conversationId, phoneE164);
}

async function persistEvalMessage(
  opts: DispatchOpts,
  conversationId: string,
  channel: "sms" | "email",
): Promise<DispatchToCustomerResult> {
  const message = await prisma.message.create({
    data: {
      conversationId,
      channel,
      direction: "outbound",
      authorActorId: null,
      status: "sent",
      body: channel === "sms" ? opts.body : null,
      bodyText: channel === "email" ? opts.body : null,
      subject: channel === "email" ? (opts.subject ?? "Update from your service provider") : null,
      blooioMessageSid: channel === "sms" ? `eval-dispatch:${opts.idempotencyKey}` : null,
      agentmailMessageId: channel === "email" ? `eval-dispatch:${opts.idempotencyKey}` : null,
      toolCalls: [],
    },
    select: { id: true },
  });

  await recordIdempotentDispatch({
    tenantId: opts.tenantId,
    conversationId,
    customerActorId: opts.customerActorId,
    idempotencyKey: opts.idempotencyKey,
    channel,
    messageId: message.id,
  });

  return { ok: true, channel, messageId: message.id };
}

async function dispatchSmsToGroup(
  opts: DispatchOpts,
  target: CustomerSmsChatTarget,
): Promise<DispatchToCustomerResult> {
  const sendResult = await sendTextToCustomerTarget(target, opts.body, {
    idempotencyKey: opts.idempotencyKey,
  });

  if (!sendResult.ok) {
    const suppressed =
      typeof sendResult.error === "string" &&
      sendResult.error.startsWith("sms_suppressed");
    if (suppressed) {
      logger.info("dispatch_to_customer.sms_suppressed", {
        tenantId: opts.tenantId,
        customerActorId: opts.customerActorId,
      });
      return { ok: false, reason: "sms_suppressed" };
    }
    logger.warn("dispatch_to_customer.group_send_failed", {
      tenantId: opts.tenantId,
      customerActorId: opts.customerActorId,
      error: sendResult.error,
    });
    return { ok: false, reason: sendResult.error ?? "sms_send_failed" };
  }

  const conversationId = target.conversationId;
  if (!conversationId) {
    // Group exists on Blooio but DB persist failed. Still succeed without
    // double-sending; record idempotency on an anchor thread when possible.
    logger.warn("dispatch_to_customer.group_without_conversation", {
      tenantId: opts.tenantId,
      customerActorId: opts.customerActorId,
    });
    const anchor = await prisma.conversation.findFirst({
      where: {
        tenantId: opts.tenantId,
        participants: { some: { actorId: opts.customerActorId } },
      },
      select: { id: true },
      orderBy: { updatedAt: "desc" },
    });
    if (anchor) {
      await recordIdempotentDispatch({
        tenantId: opts.tenantId,
        conversationId: anchor.id,
        customerActorId: opts.customerActorId,
        idempotencyKey: opts.idempotencyKey,
        channel: "sms",
        messageId: sendResult.messageSid || `group-orphan:${opts.idempotencyKey}`,
      });
    }
    return {
      ok: true,
      channel: "sms",
      messageId: sendResult.messageSid || `group-orphan:${opts.idempotencyKey}`,
    };
  }

  const message = await prisma.message.create({
    data: {
      conversationId,
      channel: "sms",
      direction: "outbound",
      authorActorId: null,
      status: "sent",
      body: opts.body,
      blooioMessageSid: sendResult.messageSid || null,
      toolCalls: [],
    },
    select: { id: true },
  });

  if (sendResult.messageSid) {
    await prisma.transportLedger.create({
      data: {
        tenantId: opts.tenantId,
        messageId: message.id,
        channel: "sms",
        direction: "outbound",
        provider: "blooio",
        costMicros: BigInt(0),
        externalId: sendResult.messageSid,
      },
    });
  }

  await recordIdempotentDispatch({
    tenantId: opts.tenantId,
    conversationId,
    customerActorId: opts.customerActorId,
    idempotencyKey: opts.idempotencyKey,
    channel: "sms",
    messageId: message.id,
  });

  await prisma.conversation.update({
    where: { id: conversationId },
    data: { lastOutboundAt: new Date() },
  });

  return { ok: true, channel: "sms", messageId: message.id };
}

async function dispatchSms(
  opts: DispatchOpts,
  conversationId: string,
  resolvedPhoneE164: string | null,
): Promise<DispatchToCustomerResult> {
  const [customerActor, senderAddress] = await Promise.all([
    prisma.actor.findUnique({
      where: { id: opts.customerActorId },
      select: { phoneE164: true },
    }),
    getSmsSenderAddress(opts.tenantId),
  ]);

  // Prefer the reachability-resolved number (covers known contacts whose actor
  // row has no phone but who have one on a booking/quote/invoice/CRM record).
  const toPhoneE164 = resolvedPhoneE164 ?? customerActor?.phoneE164 ?? null;

  if (!toPhoneE164 || !senderAddress) {
    return { ok: false, reason: "no_sms_route" };
  }

  const sendResult = await blooioSendSmsPreferLinkPreview({
    fromPhoneE164: senderAddress,
    toPhoneE164,
    body: opts.body,
  });

  const message = await prisma.message.create({
    data: {
      conversationId,
      channel: "sms",
      direction: "outbound",
      authorActorId: null,
      status: sendResult.status === "accepted" ? "sent" : "failed",
      body: opts.body,
      blooioMessageSid: sendResult.messageSid || null,
      errorReason: sendResult.error ?? null,
      toolCalls: [],
    },
    select: { id: true },
  });

  if (sendResult.messageSid) {
    await prisma.transportLedger.create({
      data: {
        tenantId: opts.tenantId,
        messageId: message.id,
        channel: "sms",
        direction: "outbound",
        provider: "blooio",
        costMicros: BigInt(0),
        externalId: sendResult.messageSid,
      },
    });
  }

  if (sendResult.status !== "accepted") {
    logger.warn("dispatch_to_customer.sms_failed", {
      tenantId: opts.tenantId,
      customerActorId: opts.customerActorId,
      error: sendResult.error,
    });
    return { ok: false, reason: sendResult.error ?? "sms_send_failed" };
  }

  await recordIdempotentDispatch({
    tenantId: opts.tenantId,
    conversationId,
    customerActorId: opts.customerActorId,
    idempotencyKey: opts.idempotencyKey,
    channel: "sms",
    messageId: message.id,
  });

  await prisma.conversation.update({
    where: { id: conversationId },
    data: { lastOutboundAt: new Date() },
  });

  return { ok: true, channel: "sms", messageId: message.id };
}

async function dispatchEmail(
  opts: DispatchOpts,
  conversationId: string,
): Promise<DispatchToCustomerResult> {
  const customerActor = await prisma.actor.findUnique({
    where: { id: opts.customerActorId },
    select: { email: true, firstName: true, lastName: true },
  });

  if (!customerActor?.email) {
    return { ok: false, reason: "no_customer_email" };
  }

  const toName = [customerActor.firstName, customerActor.lastName]
    .filter(Boolean)
    .join(" ")
    .trim() || undefined;

  const sendResult = await sendOutboundEmail({
    tenantId: opts.tenantId,
    toEmail: customerActor.email,
    toName,
    subject: opts.subject ?? "Update from your service provider",
    bodyText: opts.body,
    conversationId,
    trigger: "job_completion_report",
    messageType: opts.messageType,
    customerId: opts.customerId,
    bookingId: opts.bookingId,
    customerPhone: opts.customerPhone,
  });

  if (sendResult.status === "queued") {
    return {
      ok: true,
      channel: "email",
      messageId: sendResult.messageId || `queued:${opts.idempotencyKey}`,
      queued: true,
    };
  }

  if (sendResult.status !== "sent") {
    return {
      ok: false,
      reason: sendResult.reason ?? sendResult.status,
    };
  }

  const message = await prisma.message.create({
    data: {
      conversationId,
      channel: "email",
      direction: "outbound",
      authorActorId: null,
      status: "sent",
      bodyText: opts.body,
      subject: opts.subject ?? "Update from your service provider",
      agentmailMessageId: sendResult.messageId || null,
      toolCalls: [],
    },
    select: { id: true },
  });

  if (sendResult.messageId) {
    await prisma.transportLedger.updateMany({
      where: {
        tenantId: opts.tenantId,
        externalId: sendResult.messageId,
        messageId: null,
      },
      data: { messageId: message.id },
    });

    const linked = await prisma.transportLedger.count({
      where: { tenantId: opts.tenantId, externalId: sendResult.messageId, messageId: message.id },
    });

    if (linked === 0) {
      await prisma.transportLedger.create({
        data: {
          tenantId: opts.tenantId,
          messageId: message.id,
          channel: "email",
          direction: "outbound",
          provider: "agentmail",
          costMicros: BigInt(0),
          externalId: sendResult.messageId,
        },
      });
    }
  }

  await recordIdempotentDispatch({
    tenantId: opts.tenantId,
    conversationId,
    customerActorId: opts.customerActorId,
    idempotencyKey: opts.idempotencyKey,
    channel: "email",
    messageId: message.id,
  });

  await prisma.conversation.update({
    where: { id: conversationId },
    data: { lastOutboundAt: new Date() },
  });

  return { ok: true, channel: "email", messageId: message.id };
}
