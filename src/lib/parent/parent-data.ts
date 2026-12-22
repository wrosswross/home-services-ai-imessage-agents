// parent-data.ts: the ONLY module that issues prisma.$queryRaw calls
// against public.* tables on behalf of the parent agent.
//
// SAFETY RULE: every exported function accepts providerProfileId as its first
// parameter (derived from ctx.scopedToProviderProfileId) and includes
// WHERE provider_profile_id = ${providerProfileId}::uuid in every SQL statement.
// The parent actor's tenantId is null; do NOT use ctx.tenantId here.
//
// BookingRow is imported from provider-data.ts to avoid duplication.
// getProviderSnapshot is re-exported under getMinorProviderSnapshot so parent
// tools do not need to import from provider-data directly.

import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import type { BookingRow } from "@/lib/provider/provider-data";
export { getProviderSnapshot as getMinorProviderSnapshot } from "@/lib/provider/provider-data";

// ─── Upcoming bookings ────────────────────────────────────────────────────────

export async function getMinorUpcomingBookings(
  providerProfileId: string,
  limit = 5,
): Promise<BookingRow[]> {
  const nowStr = new Date().toISOString();
  const clampedLimit = Math.min(limit, 20);

  const rows = await prisma.$queryRaw<Array<{
    id: string;
    status: string;
    scheduled_at: Date;
    estimated_duration_min: number | null;
    customer_first_name: string | null;
    customer_last_name: string | null;
    customer_phone: string | null;
    address_line_1: string;
    city: string;
    state: string;
    zip: string;
    quoted_amount_cents: number | null;
    service_category_name: string | null;
  }>>(Prisma.sql`
    SELECT
      b.id,
      b.status,
      b.scheduled_at,
      b.estimated_duration_min,
      u.first_name   AS customer_first_name,
      u.last_name    AS customer_last_name,
      u.phone        AS customer_phone,
      b.address_line_1,
      b.city,
      b.state,
      b.zip,
      b.quoted_amount_cents,
      sc.name        AS service_category_name
    FROM public.bookings b
    LEFT JOIN public.customer_profiles cp ON cp.id = b.customer_profile_id
    LEFT JOIN public.users u ON u.id = cp.user_id
    LEFT JOIN public.service_offerings so ON so.id = b.service_offering_id
    LEFT JOIN public.service_categories sc ON sc.id = so.service_category_id
    WHERE b.provider_profile_id = ${providerProfileId}::uuid
      AND b.scheduled_at >= ${nowStr}::timestamptz
      AND b.status NOT IN ('cancelled', 'completed', 'paid_out')
    ORDER BY b.scheduled_at ASC
    LIMIT ${clampedLimit}
  `);

  return rows.map((r) => ({
    id: r.id,
    status: r.status,
    scheduledAt: new Date(r.scheduled_at),
    estimatedDurationMin: r.estimated_duration_min !== null ? Number(r.estimated_duration_min) : null,
    customerFirstName: r.customer_first_name,
    customerLastName: r.customer_last_name,
    customerPhone: r.customer_phone,
    addressLine1: r.address_line_1,
    city: r.city,
    state: r.state,
    zip: r.zip,
    quotedAmountCents: r.quoted_amount_cents !== null ? Number(r.quoted_amount_cents) : null,
    serviceCategoryName: r.service_category_name,
  }));
}

// ─── Next single job ──────────────────────────────────────────────────────────

export async function getMinorNextJob(
  providerProfileId: string,
): Promise<BookingRow | null> {
  const rows = await getMinorUpcomingBookings(providerProfileId, 1);
  return rows[0] ?? null;
}

// ─── Earnings summary ─────────────────────────────────────────────────────────

export type EarningsSummary = {
  thisMonthCents: number;
  thisYearCents: number;
  lifetimeCents: number;
  jobsThisMonth: number;
  jobsThisYear: number;
  jobsLifetime: number;
};

export async function getMinorEarningsSummary(
  providerProfileId: string,
): Promise<EarningsSummary> {
  const now = new Date();

  const monthStart = new Date(now.getUTCFullYear(), now.getUTCMonth(), 1);
  const yearStart = new Date(now.getUTCFullYear(), 0, 1);

  const monthStartStr = monthStart.toISOString();
  const yearStartStr = yearStart.toISOString();

  type RawRow = {
    jobs_this_month: number;
    cents_this_month: number;
    jobs_this_year: number;
    cents_this_year: number;
    jobs_lifetime: number;
    cents_lifetime: number;
  };

  const rows = await prisma.$queryRaw<RawRow[]>(Prisma.sql`
    SELECT
      COUNT(*) FILTER (
        WHERE completed_at >= ${monthStartStr}::timestamptz
      )::int                                                             AS jobs_this_month,
      COALESCE(SUM(provider_payout_cents) FILTER (
        WHERE completed_at >= ${monthStartStr}::timestamptz
      ), 0)::int                                                         AS cents_this_month,
      COUNT(*) FILTER (
        WHERE completed_at >= ${yearStartStr}::timestamptz
      )::int                                                             AS jobs_this_year,
      COALESCE(SUM(provider_payout_cents) FILTER (
        WHERE completed_at >= ${yearStartStr}::timestamptz
      ), 0)::int                                                         AS cents_this_year,
      COUNT(*)::int                                                      AS jobs_lifetime,
      COALESCE(SUM(provider_payout_cents), 0)::int                       AS cents_lifetime
    FROM public.bookings
    WHERE provider_profile_id = ${providerProfileId}::uuid
      AND status IN ('completed', 'paid_out')
  `);

  const r = rows[0];
  if (!r) {
    return { thisMonthCents: 0, thisYearCents: 0, lifetimeCents: 0, jobsThisMonth: 0, jobsThisYear: 0, jobsLifetime: 0 };
  }

  return {
    thisMonthCents: Number(r.cents_this_month),
    thisYearCents: Number(r.cents_this_year),
    lifetimeCents: Number(r.cents_lifetime),
    jobsThisMonth: Number(r.jobs_this_month),
    jobsThisYear: Number(r.jobs_this_year),
    jobsLifetime: Number(r.jobs_lifetime),
  };
}

// ─── Job history ──────────────────────────────────────────────────────────────

export async function getMinorJobHistory(
  providerProfileId: string,
  limit = 10,
): Promise<BookingRow[]> {
  const clampedLimit = Math.min(limit, 20);

  const rows = await prisma.$queryRaw<Array<{
    id: string;
    status: string;
    scheduled_at: Date;
    estimated_duration_min: number | null;
    customer_first_name: string | null;
    customer_last_name: string | null;
    customer_phone: string | null;
    address_line_1: string;
    city: string;
    state: string;
    zip: string;
    quoted_amount_cents: number | null;
    service_category_name: string | null;
  }>>(Prisma.sql`
    SELECT
      b.id,
      b.status,
      b.scheduled_at,
      b.estimated_duration_min,
      u.first_name   AS customer_first_name,
      u.last_name    AS customer_last_name,
      u.phone        AS customer_phone,
      b.address_line_1,
      b.city,
      b.state,
      b.zip,
      b.quoted_amount_cents,
      sc.name        AS service_category_name
    FROM public.bookings b
    LEFT JOIN public.customer_profiles cp ON cp.id = b.customer_profile_id
    LEFT JOIN public.users u ON u.id = cp.user_id
    LEFT JOIN public.service_offerings so ON so.id = b.service_offering_id
    LEFT JOIN public.service_categories sc ON sc.id = so.service_category_id
    WHERE b.provider_profile_id = ${providerProfileId}::uuid
      AND b.status IN ('completed', 'paid_out')
    ORDER BY b.scheduled_at DESC
    LIMIT ${clampedLimit}
  `);

  return rows.map((r) => ({
    id: r.id,
    status: r.status,
    scheduledAt: new Date(r.scheduled_at),
    estimatedDurationMin: r.estimated_duration_min !== null ? Number(r.estimated_duration_min) : null,
    customerFirstName: r.customer_first_name,
    customerLastName: r.customer_last_name,
    customerPhone: r.customer_phone,
    addressLine1: r.address_line_1,
    city: r.city,
    state: r.state,
    zip: r.zip,
    quotedAmountCents: r.quoted_amount_cents !== null ? Number(r.quoted_amount_cents) : null,
    serviceCategoryName: r.service_category_name,
  }));
}

// ─── New-customer detection ───────────────────────────────────────────────────

/**
 * Returns true when this booking's customer has no prior non-cancelled
 * bookings with this provider (i.e., this is the first job with them).
 */
export async function isNewCustomer(
  providerProfileId: string,
  customerProfileId: string,
  currentBookingId: string,
): Promise<boolean> {
  const rows = await prisma.$queryRaw<Array<{ cnt: number }>>(Prisma.sql`
    SELECT COUNT(*)::int AS cnt
    FROM public.bookings
    WHERE provider_profile_id = ${providerProfileId}::uuid
      AND customer_profile_id = ${customerProfileId}::uuid
      AND id != ${currentBookingId}::uuid
      AND status NOT IN ('cancelled')
  `);
  return Number(rows[0]?.cnt ?? 0) === 0;
}
