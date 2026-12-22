import { Prisma } from "@/records/db/client";

import { prisma } from "@/records/lib/prisma";
import { GROWTH_JOB_STATUSES } from "@/records/lib/growth/growth-moves";

/** One customer who had a real job in the window, with what the relaunch list needs. */
export type SeasonCustomerRow = {
  id: string;
  name: string;
  visits: number;
  lastAt: Date | null;
  hasUpcoming: boolean;
  lastService: string | null;
  months: number[];
  hasPhone: boolean;
  paidCents: number;
};

export type SeasonMonthRow = { month: number; jobs: number };

/**
 * Real jobs with the customer each belongs to. Many jobs are booked with only
 * a name and phone on the booking, so when neither the booking nor its quote
 * links a customer, the customer whose phone matches (last 10 digits) owns it.
 */
function realJobsCte(providerProfileId: string): Prisma.Sql {
  return Prisma.sql`
    real_jobs AS (
      SELECT
        b.scheduled_at,
        COALESCE(NULLIF(TRIM(b.custom_service_name), ''), s.name) AS service_name,
        COALESCE(b.customer_id, q.customer_id, pm.id) AS customer_id
      FROM public.bookings b
      LEFT JOIN public.quotes q ON q.id = b.quote_id
      LEFT JOIN public.provider_services s ON s.id = b.provider_service_id
      LEFT JOIN LATERAL (
        SELECT c.id
        FROM public.customers c
        WHERE b.customer_id IS NULL
          AND q.customer_id IS NULL
          AND c.provider_profile_id = ${providerProfileId}::uuid
          AND length(regexp_replace(COALESCE(b.customer_phone, ''), '\\D', '', 'g')) >= 10
          AND right(regexp_replace(COALESCE(c.phone, ''), '\\D', '', 'g'), 10)
            = right(regexp_replace(b.customer_phone, '\\D', '', 'g'), 10)
        ORDER BY c.created_at ASC
        LIMIT 1
      ) pm ON true
      WHERE b.provider_profile_id = ${providerProfileId}::uuid
        AND b.status::text = ANY(${[...GROWTH_JOB_STATUSES]}::text[])
    )
  `;
}

/**
 * Customers with a real job between windowStart and now, whole tenant. Times
 * are stored wall-clock fields, so `now` must be the provider's wall clock too.
 */
export async function loadSeasonCustomers(
  providerProfileId: string,
  windowStart: Date,
  now: Date,
): Promise<SeasonCustomerRow[]> {
  const rows = await prisma.$queryRaw<
    Array<{
      id: string;
      name: string | null;
      visits: number;
      last_at: Date | null;
      has_upcoming: boolean;
      last_service: string | null;
      months: number[] | null;
      has_phone: boolean;
      paid_cents: number;
    }>
  >(Prisma.sql`
    WITH ${realJobsCte(providerProfileId)},
    per_customer AS (
      SELECT
        customer_id,
        COUNT(*) FILTER (WHERE scheduled_at >= ${windowStart} AND scheduled_at < ${now})::int AS visits,
        MAX(scheduled_at) FILTER (WHERE scheduled_at < ${now}) AS last_at,
        BOOL_OR(scheduled_at >= ${now}) AS has_upcoming,
        (ARRAY_AGG(service_name ORDER BY scheduled_at DESC)
          FILTER (WHERE scheduled_at < ${now} AND service_name IS NOT NULL))[1] AS last_service,
        ARRAY_AGG(DISTINCT EXTRACT(MONTH FROM scheduled_at)::int)
          FILTER (WHERE scheduled_at >= ${windowStart} AND scheduled_at < ${now}) AS months
      FROM real_jobs
      WHERE customer_id IS NOT NULL
      GROUP BY customer_id
    )
    SELECT
      c.id,
      c.name,
      pc.visits,
      pc.last_at,
      pc.has_upcoming,
      pc.last_service,
      pc.months,
      (COALESCE(c.phone, '') <> '') AS has_phone,
      COALESCE((
        SELECT SUM(i.total_cents)
        FROM public.invoices i
        WHERE i.provider_profile_id = ${providerProfileId}::uuid
          AND i.customer_id = c.id
          AND i.status::text = 'paid'
      ), 0)::int AS paid_cents
    FROM per_customer pc
    JOIN public.customers c
      ON c.id = pc.customer_id
     AND c.provider_profile_id = ${providerProfileId}::uuid
    WHERE pc.visits > 0
  `);

  return rows.map((r) => ({
    id: r.id,
    name: r.name?.trim() || "",
    visits: Number(r.visits),
    lastAt: r.last_at,
    hasUpcoming: Boolean(r.has_upcoming),
    lastService: r.last_service,
    months: (r.months ?? []).map(Number),
    hasPhone: Boolean(r.has_phone),
    paidCents: Number(r.paid_cents ?? 0),
  }));
}

/** Real jobs per calendar month (1-12) in the window, for finding the season. */
export async function loadSeasonMonths(
  providerProfileId: string,
  windowStart: Date,
  now: Date,
): Promise<SeasonMonthRow[]> {
  const rows = await prisma.$queryRaw<Array<{ month: number; jobs: number }>>(Prisma.sql`
    WITH ${realJobsCte(providerProfileId)}
    SELECT EXTRACT(MONTH FROM scheduled_at)::int AS month, COUNT(*)::int AS jobs
    FROM real_jobs
    WHERE scheduled_at >= ${windowStart} AND scheduled_at < ${now}
    GROUP BY 1
    ORDER BY 1
  `);
  return rows.map((r) => ({ month: Number(r.month), jobs: Number(r.jobs) }));
}
