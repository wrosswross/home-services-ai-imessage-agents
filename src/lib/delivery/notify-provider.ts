// Server-side provider SMS notification into the active provider_dm thread.

import { blooioAdapter } from "@/lib/channels/blooio/adapter";
import { mergeCollectedFacts } from "@/lib/calendar/calendar-facts";
import { isEvalMode } from "@/lib/delivery/is-eval-mode";
import { getSmsSenderAddress } from "@/lib/delivery/sms-sender";
import { findTenantProviderActor } from "@/lib/identity/tenant-provider-actor";
import { ensureProviderThread } from "@/lib/inbox/ensure-provider-thread";
import { linkOpenTaskToProviderThread } from "@/lib/inbox/task-sync";
import { logger } from "@/lib/logger";
import { prisma } from "@/lib/prisma";

export async function notifyProvider(opts: {
  tenantId: string;
  message: string;
  sourceConversationId?: string;
  pendingFacts?: Record<string, unknown>;
  mediaImageUrls?: string[];
}): Promise<{ ok: true } | { ok: false; reason: string }> {
  const providerActor = await findTenantProviderActor(opts.tenantId);

  if (!providerActor) {
    return { ok: false, reason: "no_provider_actor" };
  }

  let providerConvId: string;
  try {
    providerConvId = await ensureProviderThread({
      tenantId: opts.tenantId,
      providerActorId: providerActor.id,
      providerPhoneE164: providerActor.phoneE164,
    });
  } catch {
    return { ok: false, reason: "no_provider_dm_conversation" };
  }

  const facts: Record<string, unknown> = { ...(opts.pendingFacts ?? {}) };
  if (opts.sourceConversationId) {
    facts.referencedConversationId = opts.sourceConversationId;
  }

  if (Object.keys(facts).length > 0) {
    await mergeCollectedFacts(providerConvId, facts);
  }

  if (opts.sourceConversationId) {
    const customerActorId =
      typeof opts.pendingFacts?.customerActorId === "string"
        ? opts.pendingFacts.customerActorId
        : null;
    await linkOpenTaskToProviderThread(
      opts.tenantId,
      providerConvId,
      opts.sourceConversationId,
      customerActorId,
    );
  }

  if (isEvalMode()) {
    await prisma.message.create({
      data: {
        conversationId: providerConvId,
        channel: "sms",
        direction: "outbound",
        authorActorId: null,
        status: "sent",
        body: opts.message,
        blooioMessageSid: `eval-provider-notify:${Date.now()}`,
        toolCalls:
          opts.mediaImageUrls && opts.mediaImageUrls.length > 0
            ? [{ type: "media", imageUrls: opts.mediaImageUrls }]
            : [],
      },
    });
    return { ok: true };
  }

  const senderAddress = await getSmsSenderAddress(opts.tenantId);

  if (!providerActor.phoneE164 || !senderAddress) {
    logger.warn("notify_provider.no_sms_route", {
      tenantId: opts.tenantId,
      hasPhone: Boolean(providerActor.phoneE164),
      hasEndpoint: Boolean(senderAddress),
    });
    return { ok: false, reason: "no_provider_sms_route" };
  }

  const mediaImageUrls = (opts.mediaImageUrls ?? []).filter(Boolean).slice(0, 6);
  const sendResult =
    mediaImageUrls.length > 0
      ? await blooioAdapter.sendMedia({
          fromPhoneE164: senderAddress,
          toPhoneE164: providerActor.phoneE164,
          cardImageUrls: mediaImageUrls,
          trailingText: opts.message,
        })
      : await blooioAdapter.send({
          fromPhoneE164: senderAddress,
          toPhoneE164: providerActor.phoneE164,
          body: opts.message,
        });

  const message = await prisma.message.create({
    data: {
      conversationId: providerConvId,
      channel: "sms",
      direction: "outbound",
      authorActorId: null,
      status: sendResult.status === "accepted" ? "sent" : "failed",
      body: opts.message,
      blooioMessageSid: sendResult.messageSid || null,
      errorReason: sendResult.error ?? null,
      toolCalls:
        mediaImageUrls.length > 0
          ? [{ type: "media", imageUrls: mediaImageUrls }]
          : [],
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
        status: sendResult.status === "accepted" ? "accepted" : "failed",
        failureReason: sendResult.error ?? null,
      },
    });
  }

  if (sendResult.status !== "accepted") {
    return { ok: false, reason: sendResult.error ?? "sms_send_failed" };
  }

  await prisma.conversation.update({
    where: { id: providerConvId },
    data: { lastOutboundAt: new Date() },
  });

  return { ok: true };
}
