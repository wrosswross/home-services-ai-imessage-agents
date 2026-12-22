// Cron: every 15 minutes, drains approved OutboundQueueItem rows whose
// scheduledFor has passed. Email goes through sendOutboundEmail; SMS goes
// through deliverCustomerSms / dispatchToCustomer (suppression +
// Group-first). Batches of 50 keep each run short.

import { inngest } from "@/inngest/client";
import { prisma } from "@/lib/prisma";
import { logger } from "@/lib/logger";
import { releaseQueuedReviewAsk } from "@/lib/provider/release-queued-review-ask";
import {
  sendOutboundEmail,
  type OutboundEmailTrigger,
} from "@/lib/channels/agentmail/outbound";
import { deliverCustomerSms } from "@/lib/delivery/deliver-customer-sms";
import { resolveCustomerCoordinationSmsTarget } from "@/lib/delivery/customer-provider-group";
import {
  CUSTOMER_TRANSACTIONAL_TRIGGERS,
  reserveCustomerProactiveSms,
} from "@/lib/delivery/proactive-sms-budget";
import { tryNormalizePhone } from "@/lib/identity/normalize";
import {
  CUSTOMER_COMMUNICATION_CONTROL_IDS,
  type CustomerCommunicationControlId,
} from "@/lib/provider/customer-communication-policy";
import { isCustomerCommunicationEnabledForBooking } from "@/lib/provider/customer-communication-overrides";
import {
  parseEmailQueueMeta,
  parseSmsQueueMeta,
} from "@/lib/messaging/gate-customer-send";
import {
  isCustomerCommunicationCatalogId,
  type CustomerCommunicationCatalogId,
} from "@/lib/provider/customer-communication-policy";

// Maps OutboundTrigger enum values to the OutboundEmailTrigger union expected
// by sendOutboundEmail. Values that don't map default to "seasonal_outreach".
const TRIGGER_MAP: Record<string, OutboundEmailTrigger> = {
  seasonal_outreach: "seasonal_outreach",
  follow_up: "quote_follow_up",
  reminder: "payment_reminder",
  quote_delivery: "quote_delivery",
  invoice_delivery: "invoice_delivery",
  quote_follow_up: "quote_follow_up",
  payment_reminder: "payment_reminder",
  job_completion_report: "job_completion_report",
  daily_digest: "daily_digest",
  weekly_digest: "weekly_digest",
  monthly_digest: "monthly_digest",
  review_request: "review_request",
};

async function resolveSmsPhone(item: {
  toPhone: string | null;
  conversationId: string | null;
}): Promise<string | null> {
  if (item.toPhone) {
    return tryNormalizePhone(item.toPhone);
  }
  if (!item.conversationId) return null;

  const participant = await prisma.conversationParticipant.findFirst({
    where: {
      conversationId: item.conversationId,
      removedAt: null,
      role: "homeowner",
    },
    select: {
      phoneE164: true,
      actor: { select: { phoneE164: true } },
    },
    orderBy: { addedAt: "asc" },
  });

  const raw = participant?.phoneE164 ?? participant?.actor?.phoneE164 ?? null;
  return raw ? tryNormalizePhone(raw) : null;
}

async function ensureCustomerActorId(phoneE164: string): Promise<string> {
  const actor = await prisma.actor.upsert({
    where: { phoneE164 },
    update: {},
    create: { kind: "homeowner", phoneE164, intakeVersion: 1 },
    select: { id: true },
  });
  return actor.id;
}

function messageTypeFromSmsQueueItem(item: {
  id: string;
  bodyHtml: string | null;
  trigger: string;
}): CustomerCommunicationCatalogId | undefined {
  const meta = parseSmsQueueMeta(item.bodyHtml);
  if (meta) return meta.messageType;
  if (item.trigger === "quote_follow_up" || item.trigger === "follow_up") {
    return "quoteFollowUps";
  }
  if (item.trigger === "payment_reminder") return "paymentReminders";
  if (item.trigger === "quote_delivery") return "quoteDelivery";
  if (item.trigger === "invoice_delivery") return "invoiceDelivery";
  if (item.trigger === "review_request") return "reviewRequests";
  if (item.trigger === "welcome") return "customerWelcome";
  if (item.trigger === "job_completion_report") return "jobCompletionReport";
  return "appointmentConfirmations24h";
}

async function updateBookingDelivery(
  queueItemId: string,
  data: {
    status: "accepted" | "failed" | "cancelled" | "skipped";
    messageId?: string;
    reason?: string;
    acceptedAt?: Date;
  },
): Promise<void> {
  await prisma.bookingCommunicationDelivery.updateMany({
    where: { queueItemId },
    data,
  });
}

type DurableStep = {
  // Inngest Jsonify's step results; QA/tests pass a passthrough runner.
  run: (name: string, fn: () => unknown) => unknown;
};

function typedStep(step: DurableStep) {
  return {
    run: async <T>(name: string, fn: () => T | Promise<T>): Promise<T> =>
      (await step.run(name, fn)) as T,
  };
}

const DUE_ITEM_SELECT = {
  id: true,
  tenantId: true,
  body: true,
  bodyHtml: true,
  subject: true,
  toEmail: true,
  toName: true,
  toPhone: true,
  channel: true,
  trigger: true,
  conversationId: true,
  requestedBy: true,
  approvedBy: true,
} as const;

type CancellableQueueItem = {
  id: string;
  tenantId: string;
  channel: string;
  bodyHtml: string | null;
  toName: string | null;
};

/** Cancel a queued send. A review ask it carried is released, not kept. */
async function cancelQueueItem(
  item: CancellableQueueItem,
  reason: string | undefined,
): Promise<void> {
  await prisma.outboundQueueItem.update({
    where: { id: item.id },
    data: { status: "cancelled" },
  });
  await releaseQueuedReviewAsk(item, reason);
}

/** Approved email/SMS rows whose scheduledFor has already passed. */
export async function findDueOutboundQueueItems(now: Date = new Date()) {
  return prisma.outboundQueueItem.findMany({
    where: {
      status: "approved",
      channel: { in: ["email", "sms"] },
      scheduledFor: { lte: now },
    },
    select: DUE_ITEM_SELECT,
    orderBy: { scheduledFor: "asc" },
    take: 50,
  });
}

async function bookingAutomationStillEnabled(
  queueItemId: string,
): Promise<boolean> {
  const delivery = await prisma.bookingCommunicationDelivery.findUnique({
    where: { queueItemId },
    select: { tenantId: true, bookingId: true, controlId: true },
  });
  if (!delivery) return true;
  if (
    !CUSTOMER_COMMUNICATION_CONTROL_IDS.includes(
      delivery.controlId as CustomerCommunicationControlId,
    )
  ) {
    return false;
  }
  const preferences = await prisma.providerPreferences.findUnique({
    where: { tenantId: delivery.tenantId },
    select: { channelPolicy: true, proactiveEnabled: true },
  });
  if (preferences?.proactiveEnabled === false) return false;
  return isCustomerCommunicationEnabledForBooking({
    tenantId: delivery.tenantId,
    bookingId: delivery.bookingId,
    channelPolicy: preferences?.channelPolicy,
    controlId: delivery.controlId as CustomerCommunicationControlId,
  });
}

/**
 * Production outbound drain. Tests and QA pass `now` so due-item selection,
 * quiet hours, budget deferral, and send timestamps stay deterministic.
 */
export async function runProcessOutboundQueue(opts?: {
  now?: Date;
  step?: DurableStep;
}): Promise<{ processed: number; sent: number; failed: number }> {
  const now = opts?.now ?? new Date();
  const step = typedStep(
    opts?.step ?? {
      run: async (_name: string, fn: () => unknown) => fn(),
    },
  );

  const items = await step.run("fetch-pending", async () =>
    findDueOutboundQueueItems(now),
  );

  if (items.length === 0) return { processed: 0, sent: 0, failed: 0 };

  let sent = 0;
  let failed = 0;

  for (const item of items) {
    if (item.channel === "sms") {
      const smsResult = await step.run(`send-sms-${item.id}`, async () => {
        if (!(await bookingAutomationStillEnabled(item.id))) {
          await cancelQueueItem(item, "automation_disabled");
          await updateBookingDelivery(item.id, {
            status: "skipped",
            reason: "Disabled before the scheduled send.",
          });
          return {
            outcome: "skipped" as const,
            reason: "automation_disabled",
          };
        }
        const phone = await resolveSmsPhone(item);
        if (!phone) {
          await cancelQueueItem(item, "no_phone");
          await updateBookingDelivery(item.id, {
            status: "skipped",
            reason: "No customer phone number is available.",
          });
          return { outcome: "failed" as const, reason: "no_phone" };
        }

        // Non-transactional SMS requires explicit per-send approval.
        if (
          !CUSTOMER_TRANSACTIONAL_TRIGGERS.has(item.trigger) &&
          !item.approvedBy
        ) {
          await cancelQueueItem(item, "non_transactional");
          await updateBookingDelivery(item.id, {
            status: "cancelled",
            reason: "The send was not approved.",
          });
          logger.warn("outbound_queue.sms_non_transactional_blocked", {
            itemId: item.id,
            trigger: item.trigger,
          });
          return { outcome: "failed" as const, reason: "non_transactional" };
        }

        const customerActorId = await ensureCustomerActorId(phone);
        // Prefer an existing group/DM so the budget reservation has a durable
        // conversation to hang on before the send.
        let conversationId = item.conversationId;
        if (!conversationId) {
          const target = await resolveCustomerCoordinationSmsTarget({
            tenantId: item.tenantId,
            customerPhoneE164: phone,
          });
          conversationId = target?.conversationId ?? null;
        }

        const reserved = await reserveCustomerProactiveSms({
          tenantId: item.tenantId,
          customerActorId,
          conversationId,
          now,
        });
        if (!reserved) {
          await prisma.outboundQueueItem.update({
            where: { id: item.id },
            data: {
              scheduledFor: new Date(now.getTime() + 12 * 60 * 60 * 1000),
            },
          });
          return { outcome: "queued" as const, reason: "budget" };
        }

        const smsMeta = parseSmsQueueMeta(item.bodyHtml);
        const messageType =
          smsMeta?.messageType ?? messageTypeFromSmsQueueItem(item);

        const result = await deliverCustomerSms({
          tenantId: item.tenantId,
          phoneE164: phone,
          body: item.body,
          idempotencyKey: `outbound-queue:${item.id}`,
          messageType,
          customerId: smsMeta?.customerId,
          bookingId: smsMeta?.bookingId,
          existingQueueItemId: item.id,
          reviewRequestId: smsMeta?.reviewRequestId,
        });

        if (result.ok && "handedOff" in result) {
          // The gateway holds it (quiet hours, a copy already waiting) and will
          // send it itself; this row must not fire again in 15 minutes.
          await prisma.outboundQueueItem.update({
            where: { id: item.id },
            data: { status: "sent", sentAt: now },
          });
          return { outcome: "queued" as const, reason: "gateway_deferred" };
        }
        if (result.ok && result.queued) {
          return { outcome: "queued" as const, reason: "resolve_send_deferred" };
        }

        if (result.ok) {
          await prisma.outboundQueueItem.update({
            where: { id: item.id },
            data: { status: "sent", sentAt: now },
          });
          await updateBookingDelivery(item.id, {
            status: "accepted",
            messageId: result.messageId,
            acceptedAt: now,
          });
          return { outcome: "accepted" as const };
        }

        if (result.reason === "sms_suppressed") {
          await cancelQueueItem(item, "sms_suppressed");
          await updateBookingDelivery(item.id, {
            status: "skipped",
            reason: "The customer has opted out of text messages.",
          });
          logger.info("outbound_queue.sms_suppressed", { itemId: item.id });
          return { outcome: "failed" as const, reason: "sms_suppressed" };
        }

        await cancelQueueItem(item, result.reason);
        await updateBookingDelivery(item.id, {
          status: "failed",
          reason: result.reason,
        });
        logger.warn("outbound_queue.sms_send_failed", {
          itemId: item.id,
          reason: result.reason,
        });
        return { outcome: "failed" as const, reason: result.reason };
      });

      if (smsResult.outcome === "accepted") sent++;
      else if (smsResult.outcome === "failed") failed++;
      continue;
    }

    // ── Email path (unchanged) ───────────────────────────────────────────
    if (!item.toEmail) {
      await step.run(`skip-no-email-${item.id}`, async () => {
        await cancelQueueItem(item, "no_email");
      });
      failed++;
      continue;
    }

    const sendResult = await step.run(`send-${item.id}`, async () => {
      const emailMeta = parseEmailQueueMeta(item.bodyHtml);
      const trigger = (emailMeta?.meta.trigger as OutboundEmailTrigger | undefined)
        ?? TRIGGER_MAP[item.trigger]
        ?? "seasonal_outreach";
      return sendOutboundEmail({
        tenantId: item.tenantId,
        toEmail: item.toEmail!,
        toName: item.toName ?? undefined,
        subject: item.subject ?? "Message from Village",
        bodyText: item.body,
        bodyHtml: emailMeta?.bodyHtml ?? item.bodyHtml ?? undefined,
        trigger,
        messageType:
          emailMeta?.meta.messageType &&
          isCustomerCommunicationCatalogId(emailMeta.meta.messageType)
            ? emailMeta.meta.messageType
            : undefined,
        conversationId: item.conversationId ?? undefined,
        reviewRequestId: emailMeta?.meta.reviewRequestId,
      });
    });

    await step.run(`update-status-${item.id}`, async () => {
      if (sendResult.status === "sent") {
        await prisma.outboundQueueItem.update({
          where: { id: item.id },
          data: { status: "sent", sentAt: now },
        });
      } else if (sendResult.status === "queued") {
        // Throttled or in quiet hours; left as-is for next cron tick
      } else {
        await cancelQueueItem(item, sendResult.reason);
        logger.warn("outbound_queue.send_failed", {
          itemId: item.id,
          reason: sendResult.reason,
        });
      }
    });

    if (sendResult.status === "sent") sent++;
    else if (sendResult.status !== "queued") failed++;
  }

  return { processed: items.length, sent, failed };
}

export const processOutboundQueue = inngest.createFunction(
  { id: "process-outbound-queue" },
  { cron: "*/15 * * * *" },
  async ({ step }) => runProcessOutboundQueue({ step }),
);
