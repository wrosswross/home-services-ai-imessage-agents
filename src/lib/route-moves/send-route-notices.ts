// Day-ahead texts for the weekly route: a
// customer whose plan visit moves to another day hears about it at 5 PM the
// day before the earlier of the two days. Village's accept emits
// `comms/route.moves.accepted` and the route-day-ahead function waits for each
// notice time; sweep-open-loops is the backstop for a lost event. Both send
// through here, so a text never goes twice.
//
// Every text goes through deliverCustomerSms, so the Customer Message Gateway
// applies quiet hours, the daily cap, the content guard, consent and STOP
// suppression. A text is stamped once the gateway has it; the idempotency key
// keeps a retried or doubled run from texting anyone twice.

import { deliverCustomerSms } from "@/lib/delivery/deliver-customer-sms";
import { logger } from "@/lib/logger";
import { markRouteNoticeSent } from "@/lib/provider/public-write";

import { dayAheadText, firstNameOf } from "./route-copy";
import { loadDueRouteNotices, localFace, moveStillAhead, type RouteMoveRow } from "./route-rows";

export type RouteNoticeOutcome = "sent" | "skipped" | "failed";

export function routeNoticeIdempotencyKey(visitId: string): string {
  return `route-day-ahead:${visitId}`;
}

const dayKey = (d: Date) => d.toISOString().slice(0, 10);

/** The day-ahead text for one moved visit. Slots are stored wall clock, so UTC weekdays are the owner's. */
export function routeNoticeBody(row: RouteMoveRow, now: Date = new Date()): string {
  const tomorrow = localFace(now, row.timeZone);
  tomorrow.setUTCDate(tomorrow.getUTCDate() + 1);
  return dayAheadText({
    firstName: firstNameOf(row.customerName),
    businessName: row.businessName,
    serviceName: row.serviceName,
    fromWeekday: row.fromAt.getUTCDay(),
    toWeekday: row.toAt.getUTCDay(),
    startsTomorrow: dayKey(row.toAt) === dayKey(tomorrow),
  });
}

export async function sendRouteNotice(row: RouteMoveRow, now: Date): Promise<RouteNoticeOutcome> {
  if (!row.customerPhone || !moveStillAhead(row, now)) return "skipped";
  const result = await deliverCustomerSms({
    tenantId: row.providerProfileId,
    phoneE164: row.customerPhone,
    body: routeNoticeBody(row, now),
    idempotencyKey: routeNoticeIdempotencyKey(row.id),
    messageType: "routeDayChanges",
    customerId: row.customerId,
    bookingId: row.bookingId,
  });
  if (!result.ok) {
    logger.warn("route_notice.text_failed", {
      visitId: row.id,
      tenantId: row.providerProfileId,
      reason: result.reason,
    });
    return "failed";
  }
  await markRouteNoticeSent({ tenantId: row.providerProfileId, visitId: row.id, at: now });
  return "sent";
}

type DurableStep = { run: <T>(name: string, fn: () => Promise<T>) => Promise<T> };
const passthrough: DurableStep = { run: async (_name, fn) => fn() };

const DATE_KEYS = ["fromAt", "toAt", "noticeAt", "noticeSentAt", "bookingAt"] as const;

/** Inngest step results come back as JSON: turn the ISO strings back into Dates. */
export function reviveRouteDates(row: RouteMoveRow): RouteMoveRow {
  const out = { ...row } as Record<string, unknown>;
  for (const key of DATE_KEYS) {
    const v = out[key];
    if (typeof v === "string") out[key] = new Date(v);
  }
  return out as RouteMoveRow;
}

/** Send every day-ahead text that is due. One durable step per text. */
export async function sendDueRouteNotices(opts: {
  now?: Date;
  step?: DurableStep;
}): Promise<{ sent: number; failed: number }> {
  const now = opts.now ?? new Date();
  const step = opts.step ?? passthrough;
  // A failed read (for example before Village's route tables exist) must not
  // take down the sweep it rides on.
  const due = await step.run("route-notices-due", async () => {
    try {
      return await loadDueRouteNotices(now);
    } catch (err) {
      logger.warn("route_notice.load_failed", { err: err instanceof Error ? err.message : String(err) });
      return [] as RouteMoveRow[];
    }
  });
  let sent = 0;
  let failed = 0;
  for (const row of due) {
    const outcome = await step.run(`route-notice-${row.id}`, () => sendRouteNotice(reviveRouteDates(row), now));
    if (outcome === "sent") sent += 1;
    if (outcome === "failed") failed += 1;
  }
  return { sent, failed };
}
