import { Prisma } from "@/records/db/client";

import { prisma } from "@/records/lib/prisma";
import { GROWTH_FINISHED_JOB_STATUSES, GROWTH_JOB_STATUSES } from "@/records/lib/growth/growth-moves";

/** Start of the job-timeline reason comms writes for an asked-recently skip. */
export const ASKED_RECENTLY_TIMELINE_PREFIX = "Not sent. This customer was already asked";

/**
 * Whole-tenant aggregates for the growth check. Same SQL as the messaging side
 * (src/lib/provider/growth-data.ts) so Claude and Vinny report the same
 * counts at any size, not just over the first page of rows.
 */

/** Past customers whose last real job is older than `cutoff`, with up to five first names, newest first. */
export async function loadLapsedCustomers(
  providerProfileId: string,
  cutoff: Date,
): Promise<{ count: number; firstNames: string[] }> {
  const rows = await prisma.$queryRaw<
    Array<{ lapsed_count: number; first_names: string[] | null }>
  >(
    Prisma.sql`
      WITH last_jobs AS (
        SELECT COALESCE(b.customer_id, q.customer_id) AS customer_id, MAX(b.scheduled_at) AS last_at
        FROM public.bookings b
        LEFT JOIN public.quotes q ON q.id = b.quote_id
        WHERE b.provider_profile_id = ${providerProfileId}::uuid
          AND b.status::text = ANY(${[...GROWTH_JOB_STATUSES]}::text[])
          AND COALESCE(b.customer_id, q.customer_id) IS NOT NULL
        GROUP BY 1
      )
      SELECT
        COUNT(*)::int AS lapsed_count,
        (ARRAY_AGG(split_part(TRIM(c.name), ' ', 1) ORDER BY lj.last_at DESC))[1:5] AS first_names
      FROM last_jobs lj
      JOIN public.customers c
        ON c.id = lj.customer_id
       AND c.provider_profile_id = ${providerProfileId}::uuid
      WHERE lj.last_at < ${cutoff}
    `,
  );
  const row = rows[0];
  return {
    count: Number(row?.lapsed_count ?? 0),
    firstNames: (row?.first_names ?? []).filter(Boolean),
  };
}

/** Finished jobs in the window with no customer review and no review request. */
export async function countFinishedJobsNeverAsked(
  providerProfileId: string,
  start: Date,
  now: Date,
): Promise<number> {
  const rows = await prisma.$queryRaw<Array<{ n: number }>>(Prisma.sql`
    SELECT COUNT(*)::int AS n
    FROM public.bookings b
    WHERE b.provider_profile_id = ${providerProfileId}::uuid
      AND b.status::text = ANY(${[...GROWTH_FINISHED_JOB_STATUSES]}::text[])
      AND b.scheduled_at >= ${start}
      AND b.scheduled_at <= ${now}
      AND NOT EXISTS (
        SELECT 1 FROM public.reviews r
        WHERE r.booking_id = b.id AND r.direction = 'customer_to_provider'
      )
      AND NOT EXISTS (
        SELECT 1 FROM public.review_requests rr
        WHERE rr.booking_id = b.id AND rr.provider_profile_id = ${providerProfileId}::uuid
      )
      -- Skipped because the customer was asked in the last 90 days counts as
      -- asked. The prefix matches the messaging side's ASKED_RECENTLY_TIMELINE_PREFIX.
      AND NOT EXISTS (
        SELECT 1 FROM comms.booking_communication_deliveries d
        WHERE d.tenant_id = ${providerProfileId}::uuid
          AND d.booking_id = b.id
          AND d.control_id = 'reviewRequests'
          AND d.status = 'skipped'
          AND d.reason LIKE ${`${ASKED_RECENTLY_TIMELINE_PREFIX}%`}
      )
  `);
  return Number(rows[0]?.n ?? 0);
}
