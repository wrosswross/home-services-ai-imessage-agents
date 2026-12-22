// Booking-lifecycle notices to a customer (request acknowledged, provider
// confirmed, provider declined).
//
// These go into a Village + provider + customer group whenever we can build
// one, because the customer almost always replies to them ("can we do 12:30?").
// A 1:1 notice leaves that reply on the shared-number homeowner thread with no
// provider attached, which is how a confirmed booking turns into "I'm not
// linked to a specific provider on this thread". Falls back to 1:1 delivery
// when the provider has no phone on file or Blooio cannot open the group.

import { stripEmDashes } from "@/agents/shared/strip-em-dashes";
import {
  resolveCustomerCoordinationSmsTarget,
  sendTextToCustomerTarget,
} from "@/lib/delivery/customer-provider-group";
import {
  findIdempotentDispatch,
  recordIdempotentDispatch,
} from "@/lib/delivery/dispatch-idempotency";
import { isEvalMode } from "@/lib/delivery/is-eval-mode";
import { tryNormalizePhone } from "@/lib/identity/normalize";
import { logger } from "@/lib/logger";
import { prisma } from "@/lib/prisma";
import { bookingNoticeMessageType } from "@/lib/messaging/infer-customer-sms-type";
import { gatewayDeps } from "@/lib/gateway/deps";
import type { GatewayKind } from "@/lib/gateway/kinds";
import { finishAdmittedSend, sendToCustomer } from "@/lib/gateway/send-to-customer";
import { sendSmsTransport } from "@/lib/gateway/transport";

/** What the notice is about, used for the ConversationEvent summary. */
export type BookingNoticeKind =
  | "booking_requested"
  | "booking_confirmed"
  | "booking_declined"
  | "booking_updated";

export type NotifyCustomerBookingResult =
  | { ok: true; isGroup: boolean; messageId: string | null }
  | { ok: false; reason: string };

/** Booking changes are debounced by the gateway; the rest go as they are. */
const GATEWAY_KIND: Record<BookingNoticeKind, GatewayKind> = {
  booking_requested: "booking_confirmation",
  booking_confirmed: "booking_confirmation",
  booking_declined: "status_update",
  booking_updated: "invite_update",
};

const SUMMARY_BY_KIND: Record<BookingNoticeKind, string> = {
  booking_requested: "Booking request acknowledged to customer",
  booking_confirmed: "Booking confirmation sent to customer",
  booking_declined: "Booking decline sent to customer",
  booking_updated: "Booking update sent to customer",
};

async function ensureCustomerActorId(phoneE164: string): Promise<string> {
  const actor = await prisma.actor.upsert({
    where: { phoneE164 },
    update: {},
    create: { kind: "homeowner", phoneE164, intakeVersion: 1 },
    select: { id: true },
  });
  return actor.id;
}

export async function notifyCustomerBooking(opts: {
  tenantId: string;
  phoneE164: string;
  body: string;
  idempotencyKey: string;
  kind?: BookingNoticeKind;
  bookingId?: string | null;
  /** The appointment the notice is about (wall-clock ISO), for dedupe and debounce. */
  slot?: string | null;
  /** The owner asked for this one: their message toggles don't apply. */
  ownerRequested?: boolean;
}): Promise<NotifyCustomerBookingResult> {
  const phoneE164 = tryNormalizePhone(opts.phoneE164);
  if (!phoneE164) return { ok: false, reason: "invalid_phone" };

  const body = stripEmDashes(opts.body);
  const kind = opts.kind ?? "booking_updated";

  const cached = await findIdempotentDispatch(opts.tenantId, opts.idempotencyKey);
  if (cached) {
    return { ok: true, isGroup: false, messageId: cached.messageId };
  }

  // The gateway decides first (settings, recipient, dedupe, debounce, quiet
  // hours, cap, content guard). A notice that may go now is sent below on the
  // group thread; one that has to wait is delivered by the gateway later.
  const messageType = bookingNoticeMessageType(kind);
  const admission = await sendToCustomer(
    {
      tenantId: opts.tenantId,
      kind: GATEWAY_KIND[kind],
      channel: "sms",
      to: phoneE164,
      body,
      bookingId: opts.bookingId ?? null,
      slot: opts.slot ?? null,
      messageType,
      ...(opts.ownerRequested ? { ownerRequested: true } : {}),
      deliver: false,
      sms: { idempotencyKey: opts.idempotencyKey },
    },
    gatewayDeps,
  );
  if (admission.status === "deferred") {
    return { ok: true, isGroup: false, messageId: admission.sendId };
  }
  if (admission.status !== "admitted") {
    if (admission.reason === "duplicate" && admission.messageId) {
      return { ok: true, isGroup: false, messageId: admission.messageId };
    }
    return { ok: false, reason: admission.status === "merged" ? "merged" : admission.reason };
  }
  const sendId = admission.sendId!;
  const finish = (outcome: Parameters<typeof finishAdmittedSend>[1]) =>
    finishAdmittedSend(sendId, outcome, gatewayDeps).catch((err) =>
      logger.warn("notify_customer_booking.gateway_record_failed", { err: String(err) }),
    );

  // Suppression is enforced inside blooioAdapter. Do not re-check here.

  const target = await resolveCustomerCoordinationSmsTarget({
    tenantId: opts.tenantId,
    customerPhoneE164: phoneE164,
    eventKind: "status",
  });

  // No provider phone, dual-role same number, or Blooio refused the group:
  // fall back to the 1:1 pipeline. Same-number is still a real customer send
  // (request-received / confirmation must not be dropped for dual-role phones).
  if (!target || !target.isGroup) {
    // Already admitted by the gateway: hand it straight to the 1:1 transport.
    const fallback = await sendSmsTransport({
      sendId,
      tenantId: opts.tenantId,
      conversationId: null,
      customerActorId: null,
      customerId: null,
      bookingId: opts.bookingId ?? null,
      recipient: phoneE164,
      body,
      subject: null,
      // The owner asked for this one; their toggle doesn't stop it here either.
      messageType: opts.ownerRequested ? null : messageType,
      ...(opts.ownerRequested ? { ownerRequested: true } : {}),
      sms: { idempotencyKey: opts.idempotencyKey },
    });
    if (fallback.status === "sent" || fallback.status === "deferred") {
      await finish({ ok: true, messageId: fallback.messageId });
      return { ok: true, isGroup: false, messageId: fallback.messageId };
    }
    await finish({ ok: false, reason: fallback.reason });
    return { ok: false, reason: fallback.reason };
  }

  const customerActorId = await ensureCustomerActorId(phoneE164);
  const conversationId = target.conversationId;

  const sendResult = isEvalMode()
    ? { ok: true, messageSid: `eval-booking-notify:${opts.idempotencyKey}` }
    : await sendTextToCustomerTarget(target, body, {
        idempotencyKey: opts.idempotencyKey,
      }).catch(async (err: unknown) => {
        // Not left "sending": a retry must not look like a duplicate.
        await finish({ ok: false, reason: "transport_error" });
        throw err;
      });

  if (!sendResult.ok) {
    const suppressed =
      typeof sendResult.error === "string" &&
      sendResult.error.startsWith("sms_suppressed");
    if (suppressed) {
      logger.info("notify_customer_booking.sms_suppressed", { tenantId: opts.tenantId });
      await finish({ ok: false, reason: "sms_suppressed" });
      return { ok: false, reason: "sms_suppressed" };
    }
    await finish({ ok: false, reason: "sms_send_failed" });
    logger.warn("notify_customer_booking.group_send_failed", {
      tenantId: opts.tenantId,
      kind,
    });
    return { ok: false, reason: "sms_send_failed" };
  }

  // The group exists on Blooio but its comms row failed to persist (see the
  // catch in resolveCustomerCoordinationSmsTarget). The text went out, so
  // report success rather than double-sending. Still record idempotency on an
  // anchor conversation when we can, so retries do not text the customer again.
  if (!conversationId) {
    logger.warn("notify_customer_booking.group_without_conversation", {
      tenantId: opts.tenantId,
      kind,
    });
    const anchor = await prisma.conversation.findFirst({
      where: {
        tenantId: opts.tenantId,
        participants: { some: { actorId: customerActorId } },
      },
      select: { id: true },
      orderBy: { updatedAt: "desc" },
    });
    if (anchor) {
      await recordIdempotentDispatch({
        tenantId: opts.tenantId,
        conversationId: anchor.id,
        customerActorId,
        idempotencyKey: opts.idempotencyKey,
        channel: "sms",
        messageId: sendResult.messageSid || `group-orphan:${opts.idempotencyKey}`,
      });
    }
    await finish({ ok: true, externalId: sendResult.messageSid || null });
    return { ok: true, isGroup: true, messageId: null };
  }

  const message = await prisma.message.create({
    data: {
      conversationId,
      channel: "sms",
      direction: "outbound",
      authorActorId: null,
      status: "sent",
      body,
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

  await prisma.conversationEvent.create({
    data: {
      tenantId: opts.tenantId,
      conversationId,
      customerActorId,
      kind: "status_change",
      summary: SUMMARY_BY_KIND[kind],
      metadata: {
        source: "booking_notify",
        noticeKind: kind,
        bookingId: opts.bookingId ?? null,
      },
    },
  });

  await recordIdempotentDispatch({
    tenantId: opts.tenantId,
    conversationId,
    customerActorId,
    idempotencyKey: opts.idempotencyKey,
    channel: "sms",
    messageId: message.id,
  });

  await prisma.conversation.update({
    where: { id: conversationId },
    data: { lastOutboundAt: new Date() },
  });

  await finish({ ok: true, messageId: message.id, externalId: sendResult.messageSid || null });
  return { ok: true, isGroup: true, messageId: message.id };
}
