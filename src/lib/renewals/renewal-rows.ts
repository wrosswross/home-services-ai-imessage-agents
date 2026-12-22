// Reads of Village's renewal rows (public.service_agreement_renewals) with
// what a text needs: the customer, the plan, the business and its zone.
// Read-only: every renewal write goes through Village's signed routes, except
// the two "text went out" stamps in public-write.ts.

import { Prisma } from "@prisma/client";

import { tryNormalizePhone } from "@/lib/identity/normalize";
import { prisma } from "@/lib/prisma";

import type { RenewalCopyInput } from "./renewal-copy";
import { firstNameOf } from "./renewal-copy";

/** A plan with no title or service: the terms call it "my recurring service plan". */
export const UNNAMED_PLAN = "Recurring service plan";

export type RenewalRow = {
  id: string;
  providerProfileId: string;
  agreementId: string;
  seasonYear: number;
  oldPriceCents: number;
  newPriceCents: number;
  noticeAt: Date | null;
  noticeSentAt: Date | null;
  remindAt: Date | null;
  reminderSentAt: Date | null;
  respondBy: Date | null;
  effectiveFrom: Date | null;
  /** The new season's first visit: what the texts name. */
  firstVisitAt: Date | null;
  response: "yes" | "no" | "change" | null;
  closedAt: Date | null;
  agreementStatus: string;
  customerId: string;
  customerName: string;
  customerPhone: string | null;
  planName: string;
  serviceName: string | null;
  businessName: string;
  timeZone: string;
};

type RawRow = {
  id: string;
  provider_profile_id: string;
  agreement_id: string;
  season_year: number;
  old_price_cents: number;
  new_price_cents: number;
  notice_at: Date | null;
  notice_sent_at: Date | null;
  remind_at: Date | null;
  reminder_sent_at: Date | null;
  respond_by: Date | null;
  effective_from: Date | null;
  first_visit_at: Date | null;
  response: string | null;
  closed_at: Date | null;
  agreement_status: string;
  customer_id: string;
  customer_name: string;
  customer_phone: string | null;
  title: string | null;
  service_name: string | null;
  business_name: string | null;
  first_name: string | null;
  last_name: string | null;
  timezone: string | null;
};

const SELECT = Prisma.sql`
  SELECT r.id::text AS id,
         r.provider_profile_id::text AS provider_profile_id,
         r.agreement_id::text AS agreement_id,
         r.season_year, r.old_price_cents, r.new_price_cents,
         r.notice_at, r.notice_sent_at, r.remind_at, r.reminder_sent_at,
         r.respond_by, r.effective_from, r.first_visit_at,
         r.response::text AS response, r.closed_at,
         sa.status::text AS agreement_status,
         c.id::text AS customer_id, c.name AS customer_name, c.phone AS customer_phone,
         sa.title, ps.name AS service_name,
         pp.business_name, u.first_name, u.last_name, pp.timezone
  FROM public.service_agreement_renewals r
  JOIN public.service_agreements sa ON sa.id = r.agreement_id
  JOIN public.customers c ON c.id = sa.customer_id
  JOIN public.provider_profiles pp ON pp.id = r.provider_profile_id
  LEFT JOIN public.users u ON u.id = pp.user_id
  LEFT JOIN public.provider_services ps ON ps.id = sa.provider_service_id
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

function toRow(raw: RawRow): RenewalRow {
  const owner = [raw.first_name, raw.last_name].filter(Boolean).join(" ").trim();
  return {
    id: raw.id,
    providerProfileId: raw.provider_profile_id,
    agreementId: raw.agreement_id,
    seasonYear: Number(raw.season_year),
    oldPriceCents: Number(raw.old_price_cents),
    newPriceCents: Number(raw.new_price_cents),
    noticeAt: raw.notice_at,
    noticeSentAt: raw.notice_sent_at,
    remindAt: raw.remind_at,
    reminderSentAt: raw.reminder_sent_at,
    respondBy: raw.respond_by,
    effectiveFrom: raw.effective_from,
    firstVisitAt: raw.first_visit_at,
    response: (raw.response as RenewalRow["response"]) ?? null,
    closedAt: raw.closed_at,
    agreementStatus: raw.agreement_status,
    customerId: raw.customer_id,
    customerName: raw.customer_name,
    customerPhone: raw.customer_phone,
    // Same name as Village's autopayPlanName / renewalPlanName, so the texts
    // and the autopay terms ("my recurring service plan") name it alike.
    planName: raw.title?.trim() || raw.service_name?.trim() || UNNAMED_PLAN,
    serviceName: raw.service_name?.trim() || null,
    businessName: raw.business_name?.trim() || owner || "Village",
    timeZone: validZone(raw.timezone),
  };
}

/** What renewal-copy needs to word a text for this row. */
export function copyInputFor(row: RenewalRow): RenewalCopyInput | null {
  if (!row.firstVisitAt || !row.respondBy) return null;
  return {
    firstName: firstNameOf(row.customerName),
    businessName: row.businessName,
    planName: row.planName,
    serviceName: row.serviceName,
    firstVisitAt: row.firstVisitAt,
    newPriceCents: row.newPriceCents,
    oldPriceCents: row.oldPriceCents,
    respondBy: row.respondBy,
    timeZone: row.timeZone,
  };
}

const OPEN = Prisma.sql`
  r.held_back_reason IS NULL AND r.closed_at IS NULL AND r.response IS NULL
  AND sa.status::text <> 'ended'
`;

/**
 * Asks that are due and not handed to the gateway yet. The started event
 * passes its own business and ids, so it never sends another tenant's rows.
 */
export async function loadDueAsks(
  now: Date,
  scope?: { providerProfileId: string; ids: readonly string[] },
  limit = 200,
): Promise<RenewalRow[]> {
  const idFilter =
    scope && scope.ids.length > 0
      ? Prisma.sql`AND r.provider_profile_id = ${scope.providerProfileId}::uuid
          AND r.id IN (${Prisma.join(scope.ids.map((id) => Prisma.sql`${id}::uuid`))})`
      : Prisma.empty;
  const rows = await prisma.$queryRaw<RawRow[]>(Prisma.sql`
    ${SELECT}
    WHERE ${OPEN}
      AND r.notice_at IS NOT NULL AND r.notice_at <= ${now.toISOString()}::timestamptz
      AND r.notice_sent_at IS NULL
      AND r.notice_skipped_reason IS NULL
      AND (r.respond_by IS NULL OR r.respond_by > ${now.toISOString()}::timestamptz)
      ${idFilter}
    ORDER BY r.notice_at ASC
    LIMIT ${limit}
  `);
  return rows.map(toRow);
}

/** Reminders due to customers who were asked and haven't answered. */
export async function loadDueReminders(now: Date, limit = 200): Promise<RenewalRow[]> {
  const rows = await prisma.$queryRaw<RawRow[]>(Prisma.sql`
    ${SELECT}
    WHERE ${OPEN}
      AND r.notice_sent_at IS NOT NULL
      AND r.remind_at IS NOT NULL AND r.remind_at <= ${now.toISOString()}::timestamptz
      AND r.reminder_sent_at IS NULL
      AND r.reminder_skipped_reason IS NULL
      AND (r.respond_by IS NULL OR r.respond_by > ${now.toISOString()}::timestamptz)
    ORDER BY r.remind_at ASC
    LIMIT ${limit}
  `);
  return rows.map(toRow);
}

/**
 * The renewal ask this customer is answering: asked, not answered with a yes
 * (a no or a change still waits on the owner, and they can still say yes),
 * not closed, for this business. Matched by the customer's phone, never by
 * anything in the message.
 */
export async function findOpenRenewalForPhone(
  tenantId: string,
  phone: string,
): Promise<RenewalRow | null> {
  const normalized = tryNormalizePhone(phone);
  if (!normalized) return null;
  const digits = normalized.replace(/\D/g, "").slice(-10);
  const rows = await prisma.$queryRaw<RawRow[]>(Prisma.sql`
    ${SELECT}
    WHERE r.provider_profile_id = ${tenantId}::uuid
      AND r.held_back_reason IS NULL AND r.closed_at IS NULL
      AND (r.response IS NULL OR r.response::text <> 'yes')
      AND r.notice_sent_at IS NOT NULL
      AND sa.status::text <> 'ended'
      AND right(regexp_replace(coalesce(c.phone, ''), '\\D', '', 'g'), 10) = ${digits}
    ORDER BY r.notice_sent_at DESC
    LIMIT 1
  `);
  return rows[0] ? toRow(rows[0]) : null;
}

/**
 * A renewal that stopped (deadline passed, or the owner ended it) in the last
 * 60 days for this customer: a yes that arrives now is late and goes to the
 * owner.
 */
export async function findRecentlyClosedRenewalForPhone(
  tenantId: string,
  phone: string,
  now: Date = new Date(),
): Promise<RenewalRow | null> {
  const normalized = tryNormalizePhone(phone);
  if (!normalized) return null;
  const digits = normalized.replace(/\D/g, "").slice(-10);
  const since = new Date(now.getTime() - 60 * 24 * 60 * 60 * 1000).toISOString();
  const rows = await prisma.$queryRaw<RawRow[]>(Prisma.sql`
    ${SELECT}
    WHERE r.provider_profile_id = ${tenantId}::uuid
      AND r.closed_at IS NOT NULL AND r.closed_at >= ${since}::timestamptz
      AND (r.response IS NULL OR r.response::text <> 'yes')
      AND right(regexp_replace(coalesce(c.phone, ''), '\\D', '', 'g'), 10) = ${digits}
    ORDER BY r.closed_at DESC
    LIMIT 1
  `);
  return rows[0] ? toRow(rows[0]) : null;
}

/** One renewal for this business, for the owner's decisions. */
export async function findRenewalForTenant(tenantId: string, renewalId: string): Promise<RenewalRow | null> {
  const rows = await prisma.$queryRaw<RawRow[]>(Prisma.sql`
    ${SELECT}
    WHERE r.provider_profile_id = ${tenantId}::uuid AND r.id = ${renewalId}::uuid
    LIMIT 1
  `);
  return rows[0] ? toRow(rows[0]) : null;
}

/** The open renewals for customers whose name matches, for Vinny's owner tools. */
export async function findOpenRenewalsByCustomerName(
  tenantId: string,
  name: string,
): Promise<RenewalRow[]> {
  const like = `%${name.trim().replace(/[%_]/g, "")}%`;
  const rows = await prisma.$queryRaw<RawRow[]>(Prisma.sql`
    ${SELECT}
    WHERE r.provider_profile_id = ${tenantId}::uuid
      AND r.held_back_reason IS NULL AND r.closed_at IS NULL
      AND (r.response IS NULL OR r.response::text <> 'yes')
      AND sa.status::text <> 'ended'
      AND c.name ILIKE ${like}
    ORDER BY r.season_year DESC, c.name ASC
    LIMIT 5
  `);
  return rows.map(toRow);
}
