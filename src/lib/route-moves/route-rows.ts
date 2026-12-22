// Reads of Village's weekly route rows (public.route_proposal_visits) with what
// a text needs: the customer, the service, the business and
// its zone. Read-only: Village writes every move and request through its own
// routes; comms only stamps that a day-ahead text went out (public-write.ts).

import { Prisma } from "@prisma/client";

import { tryNormalizePhone } from "@/lib/identity/normalize";
import { prisma } from "@/lib/prisma";

export type RouteMoveRow = {
  id: string;
  providerProfileId: string;
  bookingId: string;
  /** Stored wall-clock slots (UTC digits are the owner's local time). */
  fromAt: Date;
  toAt: Date;
  noticeAt: Date | null;
  noticeSentAt: Date | null;
  requestedWeekday: number | null;
  requestStatus: "open" | "fit" | "allowed" | "kept" | null;
  requestExtraMin: number | null;
  bookingAt: Date;
  customerId: string;
  customerName: string;
  customerPhone: string | null;
  serviceName: string | null;
  businessName: string;
  timeZone: string;
};

type RawRow = {
  id: string;
  provider_profile_id: string;
  booking_id: string;
  from_at: Date;
  to_at: Date;
  notice_at: Date | null;
  notice_sent_at: Date | null;
  requested_weekday: number | null;
  request_status: string | null;
  request_extra_min: number | null;
  booking_at: Date;
  customer_id: string;
  customer_name: string;
  customer_phone: string | null;
  booking_phone: string | null;
  service_name: string | null;
  business_name: string | null;
  first_name: string | null;
  last_name: string | null;
  timezone: string | null;
};

const SELECT = Prisma.sql`
  SELECT v.id::text AS id,
         v.provider_profile_id::text AS provider_profile_id,
         v.booking_id::text AS booking_id,
         v.from_at, v.to_at, v.notice_at, v.notice_sent_at,
         v.requested_weekday, v.request_status::text AS request_status, v.request_extra_min,
         b.scheduled_at AS booking_at,
         c.id::text AS customer_id, c.name AS customer_name, c.phone AS customer_phone,
         b.customer_phone AS booking_phone,
         ps.name AS service_name,
         pp.business_name, u.first_name, u.last_name, pp.timezone
  FROM public.route_proposal_visits v
  JOIN public.bookings b ON b.id = v.booking_id
  JOIN public.service_agreements sa ON sa.id = v.service_agreement_id
  JOIN public.customers c ON c.id = sa.customer_id
  JOIN public.provider_profiles pp ON pp.id = v.provider_profile_id
  LEFT JOIN public.users u ON u.id = pp.user_id
  LEFT JOIN public.provider_services ps ON ps.id = COALESCE(sa.provider_service_id, b.provider_service_id)
`;

function validZone(tz: string | null): string {
  const zone = tz?.trim();
  if (!zone) return "UTC";
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: zone }).format(new Date());
    return zone;
  } catch {
    return "UTC";
  }
}

/**
 * `now` as the owner's wall clock in UTC digits, the way Village stores
 * calendar slots, so it compares directly with from_at and to_at.
 */
export function localFace(now: Date, timeZone: string): Date {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  }).formatToParts(now);
  const n = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? 0);
  // Some engines print midnight as hour 24.
  return new Date(Date.UTC(n("year"), n("month") - 1, n("day"), n("hour") % 24, n("minute"), n("second")));
}

/** The earlier of the two days hasn't started yet for the owner. */
export function moveStillAhead(row: Pick<RouteMoveRow, "fromAt" | "toAt" | "timeZone">, now: Date): boolean {
  const earlier = Math.min(row.fromAt.getTime(), row.toAt.getTime());
  return earlier > localFace(now, row.timeZone).getTime();
}

function toRow(raw: RawRow): RouteMoveRow {
  const owner = [raw.first_name, raw.last_name].filter(Boolean).join(" ").trim();
  return {
    id: raw.id,
    providerProfileId: raw.provider_profile_id,
    bookingId: raw.booking_id,
    fromAt: raw.from_at,
    toAt: raw.to_at,
    noticeAt: raw.notice_at,
    noticeSentAt: raw.notice_sent_at,
    requestedWeekday: raw.requested_weekday == null ? null : Number(raw.requested_weekday),
    requestStatus: (raw.request_status as RouteMoveRow["requestStatus"]) ?? null,
    requestExtraMin: raw.request_extra_min == null ? null : Number(raw.request_extra_min),
    bookingAt: raw.booking_at,
    customerId: raw.customer_id,
    customerName: raw.customer_name,
    customerPhone: raw.customer_phone?.trim() || raw.booking_phone?.trim() || null,
    serviceName: raw.service_name?.trim() || null,
    businessName: raw.business_name?.trim() || owner || "Village",
    timeZone: validZone(raw.timezone),
  };
}

const DUE = Prisma.sql`
  v.applied_at IS NOT NULL
  AND v.moved = true
  AND v.notice_sent_at IS NULL
  AND b.scheduled_at = v.to_at
  AND b.status::text IN ('accepted', 'escrow_funded')
`;

/**
 * Day-ahead texts that are due and not handed to the gateway yet: the move
 * was applied, the visit is still where it was moved to and still to be done,
 * and the earlier of the two days hasn't come for the owner. The SQL bound is
 * loose (a day either side of any zone); the owner's own clock decides.
 */
export async function loadDueRouteNotices(now: Date, limit = 200): Promise<RouteMoveRow[]> {
  const at = now.toISOString();
  const rows = await prisma.$queryRaw<RawRow[]>(Prisma.sql`
    ${SELECT}
    WHERE ${DUE}
      AND v.notice_at IS NOT NULL AND v.notice_at <= ${at}::timestamptz
      AND LEAST(v.from_at, v.to_at) > ${at}::timestamptz - interval '1 day'
    ORDER BY v.notice_at ASC
    LIMIT ${limit}
  `);
  return rows.map(toRow).filter((row) => moveStillAhead(row, now));
}

/** These visits, if their day-ahead text is still to send (any notice time). */
export async function loadRouteNoticesByIds(
  tenantId: string,
  visitIds: readonly string[],
): Promise<RouteMoveRow[]> {
  if (visitIds.length === 0) return [];
  const rows = await prisma.$queryRaw<RawRow[]>(Prisma.sql`
    ${SELECT}
    WHERE ${DUE}
      AND v.provider_profile_id = ${tenantId}::uuid
      AND v.id IN (${Prisma.join(visitIds.map((id) => Prisma.sql`${id}::uuid`))})
    ORDER BY v.notice_at ASC NULLS FIRST
  `);
  return rows.map(toRow);
}

/**
 * The day change this customer is answering: texted in the last 10 days, not
 * already settled by the owner, for this business. Matched by the customer's
 * phone, never by anything in the message.
 */
export async function findRecentRouteMoveForPhone(
  tenantId: string,
  phone: string,
  now: Date = new Date(),
): Promise<RouteMoveRow | null> {
  const normalized = tryNormalizePhone(phone);
  if (!normalized) return null;
  const digits = normalized.replace(/\D/g, "").slice(-10);
  const since = new Date(now.getTime() - 10 * 24 * 60 * 60_000).toISOString();
  const rows = await prisma.$queryRaw<RawRow[]>(Prisma.sql`
    ${SELECT}
    WHERE v.provider_profile_id = ${tenantId}::uuid
      AND v.notice_sent_at IS NOT NULL AND v.notice_sent_at >= ${since}::timestamptz
      AND (v.request_status IS NULL OR v.request_status::text IN ('open', 'fit'))
      AND right(regexp_replace(coalesce(c.phone, b.customer_phone, ''), '\\D', '', 'g'), 10) = ${digits}
    ORDER BY v.notice_sent_at DESC
    LIMIT 1
  `);
  return rows[0] ? toRow(rows[0]) : null;
}

/** One route visit for this business (the owner's Needs You decision). */
export async function findRouteMoveForTenant(
  tenantId: string,
  visitId: string,
): Promise<RouteMoveRow | null> {
  const rows = await prisma.$queryRaw<RawRow[]>(Prisma.sql`
    ${SELECT}
    WHERE v.provider_profile_id = ${tenantId}::uuid AND v.id = ${visitId}::uuid
    LIMIT 1
  `);
  return rows[0] ? toRow(rows[0]) : null;
}
