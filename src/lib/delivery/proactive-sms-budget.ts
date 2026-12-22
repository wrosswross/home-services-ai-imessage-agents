// Per-tenant proactive SMS send budgets.
//
// Caps:
//   Provider proactive SMS: 2/day, 5/week
//   Customer proactive SMS: 1/day, transactional only
//
// Reservations are ConversationEvent rows (status_change) written BEFORE the
// send so a crash after a successful text cannot bypass the cap on retry.

import { prisma } from "@/lib/prisma";
import { getProviderTimezone } from "@/lib/scheduling/timezone";
import { logger } from "@/lib/logger";

export const PROVIDER_PROACTIVE_SMS_DAILY = 2;
export const PROVIDER_PROACTIVE_SMS_WEEKLY = 5;
export const CUSTOMER_PROACTIVE_SMS_DAILY = 1;

/** Quiet-hours window used only for provider Needs You SMS, not customer sends. */
export const PROACTIVE_SEND_HOURS = { start: 9, end: 20 } as const;

const BUDGET_KIND = "proactive_sms_budget";

export type ProactiveSmsAudience = "provider" | "customer";

/** Triggers allowed as customer proactive SMS without extra approval. */
export const CUSTOMER_TRANSACTIONAL_TRIGGERS = new Set([
  "reminder",
  "quote_delivery",
  "invoice_delivery",
  "review_request",
  "job_completion_report",
  "welcome",
  "payment_reminder",
  "follow_up",
  "quote_follow_up",
]);

function dayKeyInTimezone(now: Date, timezone: string): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now);
}

export async function isWithinProactiveSendHours(
  tenantId: string,
  now: Date = new Date(),
): Promise<boolean> {
  const timezone = await getProviderTimezone(tenantId, null);
  const hour = Number(
    new Intl.DateTimeFormat("en-US", {
      hour: "numeric",
      hour12: false,
      timeZone: timezone,
    }).format(now),
  );
  return hour >= PROACTIVE_SEND_HOURS.start && hour < PROACTIVE_SEND_HOURS.end;
}

/** Next in-window instant (09:00–20:00 tenant tz) for deferring queue items. */
export async function nextProactiveSendWindowStart(
  tenantId: string,
  now: Date = new Date(),
): Promise<Date> {
  // Walk forward hour-by-hour until we land in the send window. Cheap and
  // avoids hand-rolled TZ arithmetic bugs around DST.
  const cursor = new Date(now.getTime());
  for (let i = 0; i < 48; i++) {
    cursor.setTime(cursor.getTime() + 60 * 60 * 1000);
    if (await isWithinProactiveSendHours(tenantId, cursor)) {
      return cursor;
    }
  }
  return new Date(now.getTime() + 12 * 60 * 60 * 1000);
}

async function listBudgetEvents(opts: {
  tenantId: string;
  audience: ProactiveSmsAudience;
  since: Date;
  customerActorId?: string | null;
}): Promise<Array<{ metadata: unknown }>> {
  return prisma.conversationEvent.findMany({
    where: {
      tenantId: opts.tenantId,
      kind: "status_change",
      createdAt: { gte: opts.since },
      ...(opts.customerActorId
        ? { customerActorId: opts.customerActorId }
        : {}),
    },
    select: { metadata: true },
    take: 200,
  });
}

function countMatching(
  events: Array<{ metadata: unknown }>,
  audience: ProactiveSmsAudience,
  dayKey?: string,
): number {
  return events.filter((e) => {
    const meta = (e.metadata ?? {}) as Record<string, unknown>;
    if (meta.kind !== BUDGET_KIND || meta.audience !== audience) return false;
    if (dayKey && meta.dayKey !== dayKey) return false;
    return true;
  }).length;
}

/**
 * Reserve a provider proactive SMS slot. Returns false when daily or weekly
 * budget is exhausted (caller must not send).
 */
export async function reserveProviderProactiveSms(
  tenantId: string,
  now: Date = new Date(),
): Promise<boolean> {
  const timezone = await getProviderTimezone(tenantId, null);
  const todayKey = dayKeyInTimezone(now, timezone);
  const weekStart = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);

  const events = await listBudgetEvents({
    tenantId,
    audience: "provider",
    since: weekStart,
  });
  const daily = countMatching(events, "provider", todayKey);
  const weekly = countMatching(events, "provider");

  if (daily >= PROVIDER_PROACTIVE_SMS_DAILY) {
    logger.info("proactive_sms_budget.provider_daily_exhausted", { tenantId, daily });
    return false;
  }
  if (weekly >= PROVIDER_PROACTIVE_SMS_WEEKLY) {
    logger.info("proactive_sms_budget.provider_weekly_exhausted", { tenantId, weekly });
    return false;
  }

  const providerConv = await prisma.conversation.findFirst({
    where: { tenantId, mode: "provider_dm", active: true },
    orderBy: { lastInboundAt: "desc" },
    select: { id: true },
  });
  if (!providerConv) {
    // No thread to hang the reservation on. Fail closed so we do not send
    // without a durable budget marker.
    logger.warn("proactive_sms_budget.no_provider_dm", { tenantId });
    return false;
  }

  try {
    await prisma.conversationEvent.create({
      data: {
        tenantId,
        conversationId: providerConv.id,
        kind: "status_change",
        summary: "Provider proactive SMS budget reservation",
        metadata: {
          kind: BUDGET_KIND,
          audience: "provider",
          dayKey: todayKey,
          reservedAt: now.toISOString(),
        },
      },
    });
    return true;
  } catch (err) {
    logger.error("proactive_sms_budget.provider_reserve_failed", {
      tenantId,
      err: String(err),
    });
    return false;
  }
}

/**
 * Reserve a customer proactive SMS slot (1/day). customerActorId scopes the
 * daily cap per customer within the tenant.
 */
export async function reserveCustomerProactiveSms(opts: {
  tenantId: string;
  customerActorId: string;
  conversationId?: string | null;
  now?: Date;
}): Promise<boolean> {
  const now = opts.now ?? new Date();
  const timezone = await getProviderTimezone(opts.tenantId, null);
  const todayKey = dayKeyInTimezone(now, timezone);
  const since = new Date(now.getTime() - 36 * 60 * 60 * 1000);

  const events = await listBudgetEvents({
    tenantId: opts.tenantId,
    audience: "customer",
    since,
    customerActorId: opts.customerActorId,
  });
  const daily = countMatching(events, "customer", todayKey);

  if (daily >= CUSTOMER_PROACTIVE_SMS_DAILY) {
    logger.info("proactive_sms_budget.customer_daily_exhausted", {
      tenantId: opts.tenantId,
      customerActorId: opts.customerActorId,
      daily,
    });
    return false;
  }

  let conversationId = opts.conversationId ?? null;
  if (!conversationId) {
    const conv = await prisma.conversation.findFirst({
      where: {
        tenantId: opts.tenantId,
        active: true,
        participants: {
          some: { actorId: opts.customerActorId, removedAt: null },
        },
      },
      orderBy: { lastInboundAt: "desc" },
      select: { id: true },
    });
    conversationId = conv?.id ?? null;
  }

  // Cold proactive SMS may not have a customer thread yet. Hang the
  // reservation on the provider_dm so the daily cap still has a durable row.
  if (!conversationId) {
    const providerConv = await prisma.conversation.findFirst({
      where: { tenantId: opts.tenantId, mode: "provider_dm", active: true },
      orderBy: { lastInboundAt: "desc" },
      select: { id: true },
    });
    conversationId = providerConv?.id ?? null;
  }

  if (!conversationId) {
    logger.warn("proactive_sms_budget.no_conversation_for_reserve", {
      tenantId: opts.tenantId,
      customerActorId: opts.customerActorId,
    });
    return false;
  }

  try {
    await prisma.conversationEvent.create({
      data: {
        tenantId: opts.tenantId,
        conversationId,
        customerActorId: opts.customerActorId,
        kind: "status_change",
        summary: "Customer proactive SMS budget reservation",
        metadata: {
          kind: BUDGET_KIND,
          audience: "customer",
          dayKey: todayKey,
          reservedAt: now.toISOString(),
        },
      },
    });
    return true;
  } catch (err) {
    logger.error("proactive_sms_budget.customer_reserve_failed", {
      tenantId: opts.tenantId,
      err: String(err),
    });
    return false;
  }
}

export function isCustomerTransactionalTrigger(trigger: string): boolean {
  return CUSTOMER_TRANSACTIONAL_TRIGGERS.has(trigger);
}
