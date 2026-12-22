// Read-only growth signals for one provider (get_growth_check).
//
// SAFETY RULE (same as provider-data.ts): every query takes tenantId and
// filters public.* rows to provider_profile_id = tenantId (or the owner's
// user id for reviews left on their profile). Tagged-template SQL only.
//
// Definitions match the records side's growth check
// (village/src/lib/growth/growth-check.ts) so both channels report the same
// numbers.

import { Prisma } from "@prisma/client";

import { prisma } from "@/lib/prisma";
import { ASKED_RECENTLY_TIMELINE_PREFIX } from "@/lib/provider/review-request-notice";
import {
  GROWTH_FINISHED_JOB_STATUSES,
  GROWTH_JOB_STATUSES,
  GROWTH_LAPSE_DAYS,
  GROWTH_QUIZ_TRADES,
  GROWTH_REVIEW_WINDOW_DAYS,
  GROWTH_VIEWS_WINDOW_DAYS,
  type GrowthProfileGap,
  type GrowthSignals,
} from "@/lib/growth/growth-moves";
import { getStorefrontPageViewsDaily } from "@/lib/provider/analytics-chart-data";
import { buildChartWindow } from "@/lib/provider/chart-windows";
import { isBookingPageLive } from "@/lib/provider/live-booking-page";
import {
  STOREFRONT_BASE_URL,
  buildBookingPageQrUrl,
  buildBookingUrl,
} from "@/lib/provider/storefront-url";

/**
 * A job skipped because its customer was asked in the last 90 days counts
 * as asked, so the growth check does not keep suggesting a retry.
 */
function askedRecentlySkip(tenantIdSql: Prisma.Sql): Prisma.Sql {
  return Prisma.sql`EXISTS (
    SELECT 1 FROM comms.booking_communication_deliveries d
    WHERE d.tenant_id = ${tenantIdSql}
      AND d.booking_id = b.id
      AND d.control_id = 'reviewRequests'
      AND d.status = 'skipped'
      AND d.reason LIKE ${`${ASKED_RECENTLY_TIMELINE_PREFIX}%`}
  )`;
}

const DAY_MS = 24 * 60 * 60 * 1000;

export type GrowthData = {
  businessName: string;
  signals: GrowthSignals;
  bookingUrl: string | null;
  qrImageUrl: string | null;
  instantQuoteUrl: string | null;
  referralCreditCents: number;
  lapsedCustomerNames: string[];
};

type GrowthRow = {
  business_name: string | null;
  owner_first_name: string | null;
  owner_last_name: string | null;
  slug: string | null;
  storefront_enabled: boolean;
  is_publicly_visible: boolean;
  is_minor: boolean;
  parent_link_status: string | null;
  has_logo: boolean;
  has_headline: boolean;
  has_description: boolean;
  service_area_zip_count: number;
  referral_enabled: boolean;
  referral_credit_cents: number;
  new_bookings: number;
  new_leads: number;
  rr_sent: number;
  rr_answered: number;
  reviews_90d: number;
  reviews_total: number;
  unrequested_jobs: number;
  priced_services: number;
  hours_count: number;
  location_count: number;
  work_photo_count: number;
  quiz_form_id: string | null;
};

export async function getGrowthData(
  tenantId: string,
  now: Date = new Date(),
): Promise<GrowthData | null> {
  const viewsStart = new Date(now.getTime() - GROWTH_VIEWS_WINDOW_DAYS * DAY_MS);
  const reviewStart = new Date(now.getTime() - GROWTH_REVIEW_WINDOW_DAYS * DAY_MS);
  const lapseCutoff = new Date(now.getTime() - GROWTH_LAPSE_DAYS * DAY_MS);

  const jobStatuses = [...GROWTH_JOB_STATUSES];
  const finishedStatuses = [...GROWTH_FINISHED_JOB_STATUSES];
  const quizTrades = [...GROWTH_QUIZ_TRADES];

  const rows = await prisma.$queryRaw<GrowthRow[]>(Prisma.sql`
    SELECT
      pp.business_name,
      u.first_name AS owner_first_name,
      u.last_name AS owner_last_name,
      pp.slug,
      pp.storefront_enabled,
      pp.is_publicly_visible,
      u.is_minor,
      pl.status AS parent_link_status,
      (COALESCE(TRIM(pp.profile_photo_url), '') <> '') AS has_logo,
      (COALESCE(TRIM(pp.storefront_headline), '') <> '') AS has_headline,
      (COALESCE(TRIM(pp.storefront_description), '') <> '') AS has_description,
      COALESCE(cardinality(pp.service_area_zips), 0)::int AS service_area_zip_count,
      pp.referral_enabled,
      pp.referral_credit_cents,
      (SELECT COUNT(*) FROM public.bookings b
        WHERE b.provider_profile_id = pp.id
          AND b.created_at >= ${viewsStart}
          AND b.status::text = ANY(${jobStatuses}::text[]))::int AS new_bookings,
      (SELECT COUNT(*) FROM public.leads l
        WHERE l.source_provider_id = pp.id
          AND l.created_at >= ${viewsStart})::int AS new_leads,
      -- Village review links only: an external (Google/Yelp) ask can never be
      -- answered here, so it stays out of the answered-rate denominator.
      (SELECT COUNT(*) FROM public.review_requests rr
        WHERE rr.provider_profile_id = pp.id
          AND rr.sent_at >= ${reviewStart}
          AND rr.status <> 'external')::int AS rr_sent,
      (SELECT COUNT(*) FROM public.review_requests rr
        WHERE rr.provider_profile_id = pp.id
          AND rr.sent_at >= ${reviewStart}
          AND rr.status = 'responded')::int AS rr_answered,
      (
        (SELECT COUNT(*) FROM public.reviews r
          LEFT JOIN public.bookings rb ON rb.id = r.booking_id
          WHERE r.direction = 'customer_to_provider'
            AND r.is_hidden_by_provider = false
            AND (rb.provider_profile_id = pp.id OR r.reviewee_user_id = pp.user_id)
            AND r.created_at >= ${reviewStart})
        + (SELECT COUNT(*) FROM public.google_reviews g
          WHERE g.provider_profile_id = pp.id
            AND g.is_hidden_by_provider = false
            AND g.published_at >= ${reviewStart})
      )::int AS reviews_90d,
      (
        (SELECT COUNT(*) FROM public.reviews r
          LEFT JOIN public.bookings rb ON rb.id = r.booking_id
          WHERE r.direction = 'customer_to_provider'
            AND r.is_hidden_by_provider = false
            AND (rb.provider_profile_id = pp.id OR r.reviewee_user_id = pp.user_id))
        + (SELECT COUNT(*) FROM public.google_reviews g
          WHERE g.provider_profile_id = pp.id
            AND g.is_hidden_by_provider = false)
      )::int AS reviews_total,
      (SELECT COUNT(*) FROM public.bookings b
        WHERE b.provider_profile_id = pp.id
          AND b.status::text = ANY(${finishedStatuses}::text[])
          AND b.scheduled_at >= ${reviewStart}
          AND b.scheduled_at <= ${now}
          AND NOT EXISTS (
            SELECT 1 FROM public.reviews r
            WHERE r.booking_id = b.id AND r.direction = 'customer_to_provider'
          )
          AND NOT EXISTS (
            SELECT 1 FROM public.review_requests rr
            WHERE rr.booking_id = b.id AND rr.provider_profile_id = pp.id
          )
          AND NOT ${askedRecentlySkip(Prisma.sql`pp.id`)})::int AS unrequested_jobs,
      (SELECT COUNT(*) FROM public.provider_services ps
        WHERE ps.provider_profile_id = pp.id
          AND ps.is_active = true
          AND ps.deleted_at IS NULL
          AND ps.base_price_cents > 0
          AND (
            ps.pricing_type IN ('flat', 'hourly', 'starts_at')
            OR (ps.pricing_type = 'per_unit' AND COALESCE(ps.unit_label, '') <> '')
          ))::int AS priced_services,
      (SELECT COUNT(*) FROM public.availability a
        WHERE a.provider_profile_id = pp.id AND a.is_active = true)::int AS hours_count,
      (SELECT COUNT(*) FROM public.provider_service_locations sl
        WHERE sl.provider_profile_id = pp.id)::int AS location_count,
      (SELECT COUNT(*) FROM public.portfolio_projects pj
        WHERE pj.provider_profile_id = pp.id
          AND pj.is_active = true
          AND pj.is_public = true
          AND pj.media_kind = 'before_after'
          AND (COALESCE(pj.before_photo_url, '') <> '' OR COALESCE(pj.after_photo_url, '') <> ''))::int AS work_photo_count,
      (SELECT f.id::text FROM public.capture_forms f
        JOIN public.capture_form_versions v ON v.id = f.current_published_version_id
        WHERE f.provider_profile_id = pp.id
          AND f.status = 'published'
          AND f.test_mode = false
          -- Same rule as the records side's parseQuoteQuizConfig: a quiz counts
          -- when it names a trade that has an instant quote, or is the
          -- owner's own list with at least one service.
          AND (
            v.snapshot -> 'quiz' ->> 'trade' = ANY(${quizTrades}::text[])
            OR (
              v.snapshot -> 'quiz' ->> 'kind' = 'custom'
              AND jsonb_typeof(v.snapshot -> 'quiz' -> 'items') = 'array'
              AND jsonb_array_length(v.snapshot -> 'quiz' -> 'items') > 0
            )
          )
        ORDER BY f.created_at ASC
        LIMIT 1) AS quiz_form_id
    FROM public.provider_profiles pp
    JOIN public.users u ON u.id = pp.user_id
    LEFT JOIN public.parent_links pl ON pl.minor_user_id = u.id
    WHERE pp.id = ${tenantId}::uuid
    LIMIT 1
  `);
  const r = rows[0];
  if (!r) return null;

  // Lapsed = booked before, no real job since the cutoff. Group each real
  // job by its customer (direct link, else through the quote) once, then
  // join the tenant's customers.
  const lapsedRows = await prisma.$queryRaw<
    Array<{ lapsed_count: number; first_names: string[] | null }>
  >(Prisma.sql`
    WITH last_jobs AS (
      SELECT COALESCE(b.customer_id, q.customer_id) AS customer_id, MAX(b.scheduled_at) AS last_at
      FROM public.bookings b
      LEFT JOIN public.quotes q ON q.id = b.quote_id
      WHERE b.provider_profile_id = ${tenantId}::uuid
        AND b.status::text = ANY(${jobStatuses}::text[])
        AND COALESCE(b.customer_id, q.customer_id) IS NOT NULL
      GROUP BY 1
    )
    -- Up to five names, newest first, so Vinny can say who to check in with.
    SELECT
      COUNT(*)::int AS lapsed_count,
      (ARRAY_AGG(split_part(TRIM(c.name), ' ', 1) ORDER BY lj.last_at DESC))[1:5] AS first_names
    FROM last_jobs lj
    JOIN public.customers c
      ON c.id = lj.customer_id
     AND c.provider_profile_id = ${tenantId}::uuid
    WHERE lj.last_at < ${lapseCutoff}
  `);
  const lapsed = lapsedRows[0];

  // Same window get_storefront_views uses, so the two never disagree.
  const daily = await getStorefrontPageViewsDaily(
    tenantId,
    buildChartWindow("last_30_days", now),
  );
  const pageViews30d = daily.reduce((sum, d) => sum + d.views, 0);

  const profileGaps: GrowthProfileGap[] = [];
  if (!r.has_logo) profileGaps.push("logo");
  if (Number(r.priced_services) === 0) profileGaps.push("services_with_prices");
  if (Number(r.hours_count) === 0) profileGaps.push("hours");
  if (Number(r.location_count) === 0 && Number(r.service_area_zip_count) === 0) {
    profileGaps.push("service_area");
  }
  if (!r.has_headline) profileGaps.push("headline");
  if (!r.has_description) profileGaps.push("description");
  if (Number(r.work_photo_count) === 0) profileGaps.push("work_photos");

  const live = isBookingPageLive(r);

  const signals: GrowthSignals = {
    bookingPageLive: live,
    pageViews30d,
    newBookings30d: Number(r.new_bookings),
    newLeads30d: Number(r.new_leads),
    reviewRequestsSent90d: Number(r.rr_sent),
    reviewRequestsAnswered90d: Number(r.rr_answered),
    reviewsReceived90d: Number(r.reviews_90d),
    totalReviews: Number(r.reviews_total),
    completedJobsWithoutReviewRequest90d: Number(r.unrequested_jobs),
    lapsedCustomers: Number(lapsed?.lapsed_count ?? 0),
    profileGaps,
    instantQuotePublished: r.quiz_form_id != null,
    referralEnabled: Boolean(r.referral_enabled),
  };

  const businessName =
    r.business_name?.trim() ||
    [r.owner_first_name, r.owner_last_name].filter(Boolean).join(" ") ||
    "Your business";

  return {
    businessName,
    signals,
    bookingUrl: live ? buildBookingUrl(r.slug) : null,
    qrImageUrl: live ? buildBookingPageQrUrl(r.slug) : null,
    instantQuoteUrl: r.quiz_form_id ? `${STOREFRONT_BASE_URL}/f/${r.quiz_form_id}` : null,
    referralCreditCents: Number(r.referral_credit_cents),
    lapsedCustomerNames: (lapsed?.first_names ?? []).filter(Boolean),
  };
}

export type UnrequestedReviewJob = {
  bookingId: string;
  customerName: string | null;
  serviceName: string | null;
  scheduledAt: Date;
};

/** Most recent finished jobs with no review and no review request yet. */
export async function listJobsNeverAskedForReview(
  tenantId: string,
  limit = 5,
  now: Date = new Date(),
): Promise<UnrequestedReviewJob[]> {
  const reviewStart = new Date(now.getTime() - GROWTH_REVIEW_WINDOW_DAYS * DAY_MS);
  const rows = await prisma.$queryRaw<
    Array<{
      id: string;
      customer_name: string | null;
      service_name: string | null;
      scheduled_at: Date;
    }>
  >(Prisma.sql`
    SELECT
      b.id,
      COALESCE(NULLIF(TRIM(b.customer_name), ''), c.name, u.first_name) AS customer_name,
      ps.name AS service_name,
      b.scheduled_at
    FROM public.bookings b
    LEFT JOIN public.customers c ON c.id = b.customer_id
    LEFT JOIN public.customer_profiles cp ON cp.id = b.customer_profile_id
    LEFT JOIN public.users u ON u.id = cp.user_id
    LEFT JOIN public.provider_services ps ON ps.id = b.provider_service_id
    WHERE b.provider_profile_id = ${tenantId}::uuid
      AND b.status::text = ANY(${[...GROWTH_FINISHED_JOB_STATUSES]}::text[])
      AND b.scheduled_at >= ${reviewStart}
      AND b.scheduled_at <= ${now}
      AND NOT EXISTS (
        SELECT 1 FROM public.reviews r
        WHERE r.booking_id = b.id AND r.direction = 'customer_to_provider'
      )
      AND NOT EXISTS (
        SELECT 1 FROM public.review_requests rr
        WHERE rr.booking_id = b.id AND rr.provider_profile_id = ${tenantId}::uuid
      )
      AND NOT ${askedRecentlySkip(Prisma.sql`${tenantId}::uuid`)}
    ORDER BY b.scheduled_at DESC
    LIMIT ${limit}
  `);
  return rows.map((r) => ({
    bookingId: r.id,
    customerName: r.customer_name?.trim() || null,
    serviceName: r.service_name?.trim() || null,
    scheduledAt: new Date(r.scheduled_at),
  }));
}
