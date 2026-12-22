// Load send-time inputs, call resolveSend, and log every non-send. Callers
// stay responsible for honouring send / defer / block. This module does not
// change resolveSend semantics.

import { type $Enums } from "@prisma/client";
import { Prisma } from "@prisma/client";

import { logger } from "@/lib/logger";
import { prisma } from "@/lib/prisma";
import {
  isCustomerCommunicationControlId,
  type CustomerCommunicationCatalogId,
} from "@/lib/provider/customer-communication-policy";
import { ensureProviderPreferences } from "@/lib/provider/provider-preferences";
import { isSmsSuppressed } from "@/lib/suppression/sms";
import {
  resolveSend,
  type ResolveSendChannel,
  type ResolveSendCustomer,
  type ResolveSendEmailWarmup,
  type ResolveSendResult,
} from "@/lib/messaging/resolve-send";

export const RESOLVE_SEND_LOG = {
  blocked: "resolve_send.blocked",
  deferred: "resolve_send.deferred",
  channelSkipped: "resolve_send.channel_skipped",
} as const;

export type LoadAndResolveSendInput = {
  tenantId: string;
  messageType: CustomerCommunicationCatalogId;
  customerId?: string | null;
  bookingId?: string | null;
  now?: Date;
  customer?: ResolveSendCustomer;
  customerOverride?: boolean | null;
  jobOverride?: boolean | null;
  /** See ResolveSendInput.ownerRequested. */
  ownerRequested?: boolean;
  /** An automatic card charge's receipt: see ResolveSendInput.paymentRequired. */
  paymentRequired?: boolean;
};

const SMS_QUEUE_META_PREFIX = "resolveSend:";

type SmsQueueMeta = {
  v: 1;
  messageType: CustomerCommunicationCatalogId;
  customerId: string | null;
  bookingId: string | null;
  /** public.review_requests row to release if this queued ask is cancelled. */
  reviewRequestId?: string | null;
};

export function encodeSmsQueueMeta(meta: SmsQueueMeta): string {
  return `${SMS_QUEUE_META_PREFIX}${JSON.stringify(meta)}`;
}

const EMAIL_QUEUE_META_RE = /^<!--resolveSend:(\{[^<]+\})-->/;

export type EmailQueueMeta = {
  messageType: CustomerCommunicationCatalogId;
  trigger: string;
  /** public.review_requests row to release if this queued ask is cancelled. */
  reviewRequestId?: string | null;
};

export function stampEmailQueueMeta(
  bodyHtml: string | undefined,
  meta: EmailQueueMeta,
): string {
  return `<!--resolveSend:${JSON.stringify(meta)}-->${bodyHtml ?? ""}`;
}

export function parseEmailQueueMeta(
  bodyHtml: string | null,
): { meta: EmailQueueMeta; bodyHtml: string | undefined } | null {
  if (!bodyHtml) return null;
  const match = bodyHtml.match(EMAIL_QUEUE_META_RE);
  if (!match?.[1]) return null;
  try {
    const parsed = JSON.parse(match[1]) as {
      messageType?: unknown;
      trigger?: unknown;
      reviewRequestId?: unknown;
    };
    if (
      typeof parsed.messageType !== "string" ||
      typeof parsed.trigger !== "string"
    ) {
      return null;
    }
    return {
      meta: {
        messageType: parsed.messageType as CustomerCommunicationCatalogId,
        trigger: parsed.trigger,
        ...(typeof parsed.reviewRequestId === "string"
          ? { reviewRequestId: parsed.reviewRequestId }
          : {}),
      },
      bodyHtml: bodyHtml.slice(match[0].length) || undefined,
    };
  } catch {
    return null;
  }
}

export function parseSmsQueueMeta(bodyHtml: string | null): SmsQueueMeta | null {
  if (!bodyHtml?.startsWith(SMS_QUEUE_META_PREFIX)) return null;
  try {
    const parsed = JSON.parse(bodyHtml.slice(SMS_QUEUE_META_PREFIX.length)) as {
      v?: unknown;
      messageType?: unknown;
      customerId?: unknown;
      bookingId?: unknown;
      reviewRequestId?: unknown;
    };
    if (parsed.v !== 1 || typeof parsed.messageType !== "string") return null;
    return {
      v: 1,
      messageType: parsed.messageType as CustomerCommunicationCatalogId,
      customerId: typeof parsed.customerId === "string" ? parsed.customerId : null,
      bookingId: typeof parsed.bookingId === "string" ? parsed.bookingId : null,
      ...(typeof parsed.reviewRequestId === "string"
        ? { reviewRequestId: parsed.reviewRequestId }
        : {}),
    };
  } catch {
    return null;
  }
}

export function outboundTriggerForMessageType(
  messageType: CustomerCommunicationCatalogId,
): $Enums.OutboundTrigger {
  switch (messageType) {
    case "quoteFollowUps":
      return "quote_follow_up";
    case "paymentReminders":
    case "invoiceReminderManual":
      return "payment_reminder";
    case "quoteDelivery":
      return "quote_delivery";
    case "invoiceDelivery":
      return "invoice_delivery";
    case "receiptDelivery":
      return "invoice_delivery";
    case "jobCompletionReport":
      return "job_completion_report";
    case "seasonalOutreach":
      return "seasonal_outreach";
    case "reviewRequests":
      return "review_request";
    case "customerWelcome":
      return "welcome";
    default:
      // Transactional customer SMS (status, 24h, 30m, agreements, relays).
      return "reminder";
  }
}

export function logResolveSendDecision(result: ResolveSendResult): void {
  if (result.outcome === "send") return;
  logger.info(
    result.outcome === "block"
      ? RESOLVE_SEND_LOG.blocked
      : RESOLVE_SEND_LOG.deferred,
    {
      tenantId: result.tenantId,
      messageType: result.messageType,
      customerId: result.customerId,
      bookingId: result.bookingId,
      outcome: result.outcome,
      reason: result.reason,
      gate: result.gate,
      setting: result.setting,
      channels: result.channels,
      sendAt: result.sendAt.toISOString(),
      detail: result.detail,
    },
  );
}

export function logChannelSkipped(
  result: ResolveSendResult,
  channel: ResolveSendChannel,
): void {
  logger.info(RESOLVE_SEND_LOG.channelSkipped, {
    tenantId: result.tenantId,
    messageType: result.messageType,
    customerId: result.customerId,
    bookingId: result.bookingId,
    channel,
    reason: result.reason,
    gate: result.gate,
    setting: result.setting,
    channels: result.channels,
    detail: `${channel} is not in the resolved channel list.`,
  });
}

export function resolvedChannelsInclude(
  result: ResolveSendResult,
  channel: ResolveSendChannel,
): boolean {
  return result.outcome !== "block" && result.channels.includes(channel);
}

async function loadBookingCustomerId(
  tenantId: string,
  bookingId: string,
): Promise<string | null> {
  const rows = await prisma.$queryRaw<Array<{ customer_id: string | null }>>(
    Prisma.sql`
      SELECT COALESCE(customer_id, customer_profile_id) AS customer_id
      FROM public.bookings
      WHERE id = ${bookingId}::uuid
        AND provider_profile_id = ${tenantId}::uuid
      LIMIT 1
    `,
  );
  return rows[0]?.customer_id ?? null;
}

async function loadCustomerOverride(
  tenantId: string,
  customerId: string,
  messageType: CustomerCommunicationCatalogId,
): Promise<boolean | null> {
  if (!isCustomerCommunicationControlId(messageType)) return null;
  const row = await prisma.customerCommunicationOverride.findUnique({
    where: {
      tenantId_customerId_controlId: {
        tenantId,
        customerId,
        controlId: messageType,
      },
    },
    select: { enabled: true },
  });
  return row ? row.enabled : null;
}

async function loadEmailWarmup(
  tenantId: string,
  now: Date,
): Promise<ResolveSendEmailWarmup | null> {
  const endpoint = await prisma.channelEndpoint.findFirst({
    where: { tenantId, channel: "email", active: true },
    select: { warmupStartedAt: true },
  });
  if (!endpoint?.warmupStartedAt) return null;
  const daysSinceStart = Math.ceil(
    (now.getTime() - endpoint.warmupStartedAt.getTime()) / (24 * 60 * 60_000),
  );
  const dayStart = new Date(now);
  dayStart.setUTCHours(0, 0, 0, 0);
  const sentToday = await prisma.transportLedger.count({
    where: {
      tenantId,
      channel: "email",
      direction: "outbound",
      createdAt: { gte: dayStart },
    },
  });
  return { daysSinceStart, sentToday };
}

async function loadEmailSuppressed(
  tenantId: string,
  email: string,
): Promise<boolean> {
  const row = await prisma.suppression.findUnique({
    where: {
      tenantId_channel_address: {
        tenantId,
        channel: "email",
        address: email.toLowerCase(),
      },
    },
    select: { id: true, allowedAt: true },
  });
  return Boolean(row && row.allowedAt == null);
}

/**
 * Load preferences, reachability, suppression, overrides, and warmup, then
 * decide. Logs every block and defer. Pure resolveSend stays argument-only.
 */
export async function loadAndResolveSend(
  input: LoadAndResolveSendInput,
): Promise<ResolveSendResult> {
  const now = input.now ?? new Date();
  const prefs = await ensureProviderPreferences(input.tenantId);

  let customerId = input.customerId ?? null;
  if (!customerId && input.bookingId) {
    customerId = await loadBookingCustomerId(input.tenantId, input.bookingId);
  }

  const customer: ResolveSendCustomer = { ...input.customer };
  if (customer.phone) {
    customer.smsSuppressed = await isSmsSuppressed(customer.phone);
  }
  if (customer.email) {
    customer.emailSuppressed = await loadEmailSuppressed(
      input.tenantId,
      customer.email,
    );
  }

  let customerOverride = input.customerOverride;
  if (customerOverride === undefined && customerId) {
    customerOverride = await loadCustomerOverride(
      input.tenantId,
      customerId,
      input.messageType,
    );
  }

  const emailWarmup = await loadEmailWarmup(input.tenantId, now);

  const result = resolveSend({
    tenantId: input.tenantId,
    messageType: input.messageType,
    customerId,
    bookingId: input.bookingId ?? null,
    now,
    prefs,
    customer,
    customerOverride: customerOverride ?? null,
    jobOverride: input.jobOverride ?? null,
    emailWarmup,
    ...(input.ownerRequested ? { ownerRequested: true } : {}),
    ...(input.paymentRequired ? { paymentRequired: true } : {}),
  });
  logResolveSendDecision(result);
  return result;
}

export async function inboundReplyMaySend(opts: {
  tenantId: string;
  messageType: CustomerCommunicationCatalogId;
  phone?: string | null;
  email?: string | null;
}): Promise<boolean> {
  const result = await loadAndResolveSend({
    tenantId: opts.tenantId,
    messageType: opts.messageType,
    customer: {
      phone: opts.phone,
      email: opts.email,
    },
  });
  const channel: ResolveSendChannel = opts.email && !opts.phone ? "email" : "text";
  return result.outcome !== "block" && resolvedChannelsInclude(result, channel);
}

export type EnqueueDeferredSmsInput = {
  tenantId: string;
  messageType: CustomerCommunicationCatalogId;
  body: string;
  phoneE164: string;
  sendAt: Date;
  customerId?: string | null;
  bookingId?: string | null;
  conversationId?: string | null;
  toName?: string | null;
  existingQueueItemId?: string | null;
  reviewRequestId?: string | null;
};

export async function enqueueDeferredSms(
  input: EnqueueDeferredSmsInput,
): Promise<{ queueItemId: string }> {
  const meta = encodeSmsQueueMeta({
    v: 1,
    messageType: input.messageType,
    customerId: input.customerId ?? null,
    bookingId: input.bookingId ?? null,
    ...(input.reviewRequestId ? { reviewRequestId: input.reviewRequestId } : {}),
  });

  if (input.existingQueueItemId) {
    await prisma.outboundQueueItem.update({
      where: { id: input.existingQueueItemId },
      data: { scheduledFor: input.sendAt, bodyHtml: meta },
    });
    return { queueItemId: input.existingQueueItemId };
  }

  const created = await prisma.outboundQueueItem.create({
    data: {
      tenantId: input.tenantId,
      conversationId: input.conversationId ?? undefined,
      channel: "sms",
      trigger: outboundTriggerForMessageType(input.messageType),
      body: input.body,
      bodyHtml: meta,
      toPhone: input.phoneE164,
      toName: input.toName ?? undefined,
      status: "approved",
      scheduledFor: input.sendAt,
    },
    select: { id: true },
  });
  return { queueItemId: created.id };
}
