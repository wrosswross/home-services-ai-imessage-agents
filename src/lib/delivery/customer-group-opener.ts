/**
 * Ensure a customer_group without a dummy send, then use the provider's
 * approved draft as the first Blooio opener when they send it.
 */

import { blooioCreateGroupChat } from "@/lib/channels/blooio/client";
import {
  groupConversationSid,
  isPendingCustomerGroupSid,
  pendingCustomerGroupSid,
} from "@/lib/channels/conversation-sid";
import { mergeCollectedFacts } from "@/lib/calendar/calendar-facts";
import {
  loadRescheduleOpenerSend,
  PENDING_GROUP_OPENER_FACT,
  recordRescheduleOpenerSend,
} from "@/lib/calendar/reschedule-request-context";
import {
  findExistingCustomerGroup,
  persistCustomerGroupConversation,
  resolveProviderPhone,
  sendTextToCustomerTarget,
  type CustomerSmsChatTarget,
} from "@/lib/delivery/customer-provider-group";
import { getSmsSenderAddress } from "@/lib/delivery/sms-sender";
import { tryNormalizePhone } from "@/lib/identity/normalize";
import { logger } from "@/lib/logger";
import { prisma } from "@/lib/prisma";
import { gateOutboundSmsSend } from "@/lib/suppression/sms";

export async function ensureCustomerGroupWithoutSend(opts: {
  tenantId: string;
  customerPhoneE164: string;
}): Promise<CustomerSmsChatTarget | null> {
  const customerPhone = tryNormalizePhone(opts.customerPhoneE164);
  if (!customerPhone) return null;

  const fromPhoneE164 = await getSmsSenderAddress(opts.tenantId);
  if (!fromPhoneE164) return null;

  const provider = await resolveProviderPhone(opts.tenantId);
  const providerPhone = provider.phoneE164;

  if (!providerPhone) {
    logger.error("customer_provider_group.provider_phone_missing", {
      tenantId: opts.tenantId,
      reason: "ensure-without-send cannot create customer_group",
    });
    return {
      chatId: customerPhone,
      conversationId: null,
      isGroup: false,
      fromPhoneE164,
      fallbackReason: "provider_phone_missing",
    };
  }

  if (providerPhone === customerPhone) {
    return {
      chatId: customerPhone,
      conversationId: null,
      isGroup: false,
      fromPhoneE164,
      fallbackReason: "dual_role_same_phone",
    };
  }

  const existing = await findExistingCustomerGroup({
    tenantId: opts.tenantId,
    customerPhoneE164: customerPhone,
    providerPhoneE164: providerPhone,
  });
  if (existing) {
    return {
      chatId: existing.groupId || customerPhone,
      conversationId: existing.conversationId,
      isGroup: true,
      fromPhoneE164,
      pendingOpener: existing.pendingOpener,
    };
  }

  try {
    const conversation = await persistCustomerGroupConversation({
      tenantId: opts.tenantId,
      customerPhoneE164: customerPhone,
      providerPhoneE164: providerPhone,
      providerActorId: provider.actorId,
      blooioSid: pendingCustomerGroupSid(opts.tenantId, customerPhone),
      pendingOpener: true,
    });
    return {
      chatId: customerPhone,
      conversationId: conversation.id,
      isGroup: true,
      fromPhoneE164,
      pendingOpener: true,
    };
  } catch (err) {
    logger.warn("customer_provider_group.ensure_without_send_failed", {
      tenantId: opts.tenantId,
      err: err instanceof Error ? err.message : String(err),
    });
    return {
      chatId: customerPhone,
      conversationId: null,
      isGroup: false,
      fromPhoneE164,
      fallbackReason: "group_create_failed",
    };
  }
}

/** Record a Village message sent into a group, with its Blooio id for dedupe and audit. */
export async function persistOutboundGroupMessage(opts: {
  tenantId: string;
  conversationId: string;
  body: string;
  messageSid: string;
}): Promise<void> {
  const message = await prisma.message.create({
    data: {
      conversationId: opts.conversationId,
      channel: "sms",
      direction: "outbound",
      authorActorId: null,
      status: "sent",
      body: opts.body,
      blooioMessageSid: opts.messageSid || null,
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

export async function sendApprovedCustomerGroupDraft(opts: {
  tenantId: string;
  requestId: string;
  customerPhoneE164: string;
  conversationId: string;
  draftText: string;
}): Promise<{ ok: boolean; messageSid: string; replayed?: boolean; error?: string }> {
  const conversation = await prisma.conversation.findFirst({
    where: {
      id: opts.conversationId,
      tenantId: opts.tenantId,
      mode: "customer_group",
      active: true,
    },
    select: { id: true, blooioSid: true },
  });
  if (!conversation) {
    return { ok: false, messageSid: "", error: "conversation_not_found" };
  }

  const prior = await loadRescheduleOpenerSend(conversation.id, opts.requestId);
  if (prior?.messageSid) {
    return { ok: true, messageSid: prior.messageSid, replayed: true };
  }

  const customerPhone = tryNormalizePhone(opts.customerPhoneE164);
  if (!customerPhone) {
    return { ok: false, messageSid: "", error: "group_create_failed" };
  }

  const gate = await gateOutboundSmsSend({ recipient: customerPhone });
  if (!gate.allowed) {
    logger.info("customer_provider_group.opener_suppressed", {
      conversationId: conversation.id,
      requestId: opts.requestId,
      reason: gate.reason,
    });
    return { ok: false, messageSid: "", error: "sms_suppressed" };
  }

  const fromPhoneE164 = await getSmsSenderAddress(opts.tenantId);
  if (!fromPhoneE164) {
    return { ok: false, messageSid: "", error: "sms_route_missing" };
  }

  if (isPendingCustomerGroupSid(conversation.blooioSid)) {
    const provider = await resolveProviderPhone(opts.tenantId);
    const providerPhone = provider.phoneE164;
    if (!providerPhone || providerPhone === customerPhone) {
      return { ok: false, messageSid: "", error: "group_create_failed" };
    }

    const created = await blooioCreateGroupChat({
      fromPhoneE164,
      recipientPhonesE164: [customerPhone, providerPhone],
      body: opts.draftText,
      idempotencyKey: `group-create:${opts.tenantId}:${customerPhone}:${providerPhone}`,
    });
    if (created.status !== "accepted" || !created.groupId) {
      return {
        ok: false,
        messageSid: created.messageSid,
        error: created.error ?? "group_create_failed",
      };
    }

    await prisma.conversation.update({
      where: { id: conversation.id },
      data: { blooioSid: groupConversationSid(created.groupId) },
    });
    await mergeCollectedFacts(conversation.id, { [PENDING_GROUP_OPENER_FACT]: false });
    await persistOutboundGroupMessage({
      tenantId: opts.tenantId,
      conversationId: conversation.id,
      body: opts.draftText,
      messageSid: created.messageSid,
    });
    await recordRescheduleOpenerSend(conversation.id, opts.requestId, created.messageSid);
    return { ok: true, messageSid: created.messageSid };
  }

  if (!conversation.blooioSid?.startsWith("group:")) {
    return { ok: false, messageSid: "", error: "group_not_ready" };
  }

  const sent = await sendTextToCustomerTarget(
    {
      chatId: conversation.blooioSid.slice("group:".length),
      conversationId: conversation.id,
      isGroup: true,
      fromPhoneE164,
    },
    opts.draftText,
  );
  if (sent.ok) {
    await persistOutboundGroupMessage({
      tenantId: opts.tenantId,
      conversationId: conversation.id,
      body: opts.draftText,
      messageSid: sent.messageSid,
    });
    await recordRescheduleOpenerSend(conversation.id, opts.requestId, sent.messageSid);
  }
  return sent;
}
