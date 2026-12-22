// provider-data.ts: the ONLY module that issues prisma.$queryRaw calls
// against public.* tables on behalf of the provider agent.
//
// SAFETY RULE: every exported function accepts tenantId as its first parameter
// and includes WHERE provider_profile_id = $1::uuid (or an equivalent join
// filter) in every SQL statement. No function returns data from another
// tenant's rows.
//
// Do NOT call prisma.$queryRawUnsafe. All queries use the tagged-template
// form so parameters are bound by the Postgres driver.
//
// Money is stored as Int (cents) in public.*. We return cents; callers format.
//
// Job slots (bookings.scheduled_at) are stored as wall-clock UTC digits (see
// scheduling/wall-clock.ts). "Today" is picked in the provider's zone, then
// queried as that date's 00:00Z to the next 00:00Z.

import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { inclusiveDateBounds } from "@/lib/provider/chart-windows";
import type { CustomerBookingIdentifiers } from "@/lib/provider/customer-booking-identifiers";
import { buildBookingUrl } from "@/lib/provider/storefront-url";
import { getProviderTimezone } from "@/lib/scheduling/timezone";
import { instantToWallClock, wallClockTodayWindow } from "@/lib/scheduling/wall-clock";

// ─── ProviderSnapshot ─────────────────────────────────────────────────────────

export type ProviderSnapshot = {
  providerProfileId: string;
  businessName: string | null;
  ownerFirstName: string | null;
  ownerLastName: string | null;
  ownerPhone: string | null;
  zip: string | null;
  city: string | null;
  state: string | null;
  // Service-area zips captured at onboarding (public.provider_profiles.service_area_zips).
  // Authoritative signal for where the provider operates.
  serviceAreaZips: string[];
  tier: string;
  /** public.provider_profiles.plan_source; 'beta' means Pro features at no charge. */
  planSource?: string | null;
  ratingAvg: number | null;
  ratingCount: number;
  jobsCompleted: number;
  isAvailable: boolean;
  /**
   * Stripe Connect is onboarded, so customers can pay an invoice online. When
   * false the public invoice page shows a disabled Pay button, which means this
   * provider collects in person and their documents should default to receipts.
   */
  acceptsOnlinePayment: boolean;
};

type SnapshotRatingRow = {
  village_rating_avg: number | null;
  village_rating_count: number;
  google_rating_avg: string | null;
  google_rating_count: number | null;
  google_rows_avg: number | null;
  google_rows_count: number;
};

/**
 * Same rule as Village's getProviderOverallRating: visible Village reviews
 * weighted with Google (the synced place rating when present, else visible
 * Google review rows). One decimal, like the storefront.
 */
export function combineSnapshotRating(r: SnapshotRatingRow): {
  ratingAvg: number | null;
  ratingCount: number;
} {
  const googleCount = Number(r.google_rating_count ?? 0);
  const google =
    r.google_rating_avg !== null && googleCount > 0
      ? { avg: parseFloat(r.google_rating_avg), count: googleCount }
      : { avg: r.google_rows_avg, count: Number(r.google_rows_count ?? 0) };
  const parts = [
    { avg: r.village_rating_avg, count: Number(r.village_rating_count ?? 0) },
    google,
  ];
  let weighted = 0;
  let count = 0;
  for (const part of parts) {
    if (part.avg !== null && Number.isFinite(Number(part.avg)) && part.count > 0) {
      weighted += Number(part.avg) * part.count;
      count += part.count;
    }
  }
  if (count === 0) return { ratingAvg: null, ratingCount: 0 };
  return { ratingAvg: Math.round((weighted / count) * 10) / 10, ratingCount: count };
}

export async function getProviderSnapshot(
  tenantId: string,
): Promise<ProviderSnapshot | null> {
  // Single round-trip: join the provider, owner, and a lateral subquery that
  // derives the primary service city/state from the provider's most common
  // booking location. This avoids a second query (which mattered under
  // connection pressure) and is fully generalized to any market.
  const rows = await prisma.$queryRaw<
    Array<{
      provider_profile_id: string;
      business_name: string | null;
      owner_first_name: string | null;
      owner_last_name: string | null;
      owner_phone: string | null;
      service_area_zips: string[] | null;
      primary_city: string | null;
      primary_state: string | null;
      primary_zip: string | null;
      tier: string;
      plan_source: string | null;
      village_rating_avg: number | null;
      village_rating_count: number;
      google_rating_avg: string | null;
      google_rating_count: number | null;
      google_rows_avg: number | null;
      google_rows_count: number;
      jobs_completed: number;
      is_available: boolean;
      stripe_connect_id: string | null;
    }>
  >(Prisma.sql`
    SELECT
      pp.id              AS provider_profile_id,
      pp.business_name,
      u.first_name       AS owner_first_name,
      u.last_name        AS owner_last_name,
      u.phone            AS owner_phone,
      pp.service_area_zips,
      loc.city           AS primary_city,
      loc.state          AS primary_state,
      loc.zip            AS primary_zip,
      pp.tier::text,
      pp.plan_source,
      vr.avg             AS village_rating_avg,
      vr.n               AS village_rating_count,
      pp.google_rating_avg::text,
      pp.google_rating_count,
      gr.avg             AS google_rows_avg,
      gr.n               AS google_rows_count,
      pp.jobs_completed,
      pp.is_available,
      pp.stripe_connect_id
    FROM public.provider_profiles pp
    JOIN public.users u ON u.id = pp.user_id
    LEFT JOIN LATERAL (
      SELECT b.city, b.state, b.zip
      FROM public.bookings b
      WHERE b.provider_profile_id = pp.id
        AND b.city IS NOT NULL
      GROUP BY b.city, b.state, b.zip
      ORDER BY COUNT(*) DESC, b.city ASC
      LIMIT 1
    ) loc ON TRUE
    -- Ratings come only from real review rows (visible Village reviews plus
    -- synced Google), never the stored provider_profiles.rating_avg.
    LEFT JOIN LATERAL (
      SELECT COUNT(*)::int AS n, AVG(r.rating)::float8 AS avg
      FROM public.reviews r
      LEFT JOIN public.bookings rb ON rb.id = r.booking_id
      WHERE r.direction = 'customer_to_provider'
        AND r.is_hidden_by_provider = false
        AND (rb.provider_profile_id = pp.id OR r.reviewee_user_id = pp.user_id)
    ) vr ON TRUE
    LEFT JOIN LATERAL (
      SELECT COUNT(*)::int AS n, AVG(g.rating)::float8 AS avg
      FROM public.google_reviews g
      WHERE g.provider_profile_id = pp.id
        AND g.is_hidden_by_provider = false
    ) gr ON TRUE
    WHERE pp.id = ${tenantId}::uuid
    LIMIT 1
  `);

  if (rows.length === 0) return null;
  const r = rows[0]!;

  const serviceAreaZips = Array.isArray(r.service_area_zips) ? r.service_area_zips : [];

  // Prefer a representative zip that's in the service area; else the booking
  // zip; else the first service-area zip. City/state come from bookings.
  const zip = r.primary_zip && serviceAreaZips.includes(r.primary_zip)
    ? r.primary_zip
    : (serviceAreaZips[0] ?? r.primary_zip ?? null);

  return {
    providerProfileId: r.provider_profile_id,
    businessName: r.business_name,
    ownerFirstName: r.owner_first_name,
    ownerLastName: r.owner_last_name,
    ownerPhone: r.owner_phone,
    zip,
    city: r.primary_city,
    state: r.primary_state,
    serviceAreaZips,
    tier: r.tier,
    planSource: r.plan_source,
    ...combineSnapshotRating(r),
    jobsCompleted: Number(r.jobs_completed),
    isAvailable: Boolean(r.is_available),
    acceptsOnlinePayment: Boolean(r.stripe_connect_id?.trim()),
  };
}

export type VerifiedProviderOwnerContacts = {
  linkedUserId: string;
  firstName: string | null;
  phone: string | null;
  email: string | null;
};

/**
 * Resolve only contacts that Supabase Auth has verified for this tenant's
 * owning user. Public profile/customer contacts are intentionally excluded.
 */
export async function getVerifiedProviderOwnerContacts(
  tenantId: string,
): Promise<VerifiedProviderOwnerContacts | null> {
  const rows = await prisma.$queryRaw<
    Array<{
      linked_user_id: string;
      first_name: string | null;
      verified_phone: string | null;
      verified_email: string | null;
    }>
  >(Prisma.sql`
    SELECT
      pp.user_id AS linked_user_id,
      u.first_name,
      CASE
        WHEN au.phone_confirmed_at IS NOT NULL THEN au.phone
        ELSE NULL
      END AS verified_phone,
      CASE
        WHEN au.email_confirmed_at IS NOT NULL THEN au.email
        ELSE NULL
      END AS verified_email
    FROM public.provider_profiles pp
    JOIN public.users u ON u.id = pp.user_id
    JOIN auth.users au ON au.id = pp.user_id
    WHERE pp.id = ${tenantId}::uuid
      AND au.deleted_at IS NULL
    LIMIT 1
  `);

  const owner = rows[0];
  if (!owner) return null;

  return {
    linkedUserId: owner.linked_user_id,
    firstName: owner.first_name,
    phone: owner.verified_phone?.trim() || null,
    email: owner.verified_email?.trim().toLowerCase() || null,
  };
}

// ─── Crew pay visibility (public.provider_profiles.crew_pay_visibility) ───────

/**
 * Read-only across schemas: Village owns the column; crew_dm / team_group
 * tools use it to strip job totals / revenue from schedule output.
 */
export async function getCrewPayVisibility(
  tenantId: string,
): Promise<"hidden" | "own_pay" | "own_pay_and_total"> {
  const rows = await prisma.$queryRaw<Array<{ crew_pay_visibility: string | null }>>(
    Prisma.sql`
      SELECT crew_pay_visibility::text AS crew_pay_visibility
      FROM public.provider_profiles
      WHERE id = ${tenantId}::uuid
      LIMIT 1
    `,
  );
  const raw = rows[0]?.crew_pay_visibility;
  if (raw === "hidden" || raw === "own_pay" || raw === "own_pay_and_total") {
    return raw;
  }
  return "own_pay";
}

// ─── ProviderPublicContact ────────────────────────────────────────────────────

// Contact details that are safe to share with a homeowner/customer on behalf
// of the provider. These power the homeowner-facing "how do I book / how do I
// reach them" tools. Everything here is intentionally customer-facing:
//   - bookingUrl: the public storefront, only when the provider turned it on
//   - phone:      external_phone (the public contact number) falling back to
//                 the owner's account phone when external_phone is blank
//   - email:      the owner's account email (their real direct address)
export type ProviderPublicContact = {
  businessName: string | null;
  ownerFirstName: string | null;
  // Booking link only when storefront is enabled AND a slug exists. Null means
  // there is no live public page to send the homeowner to.
  bookingUrl: string | null;
  phone: string | null;
  email: string | null;
};

export async function getProviderPublicContact(
  tenantId: string,
): Promise<ProviderPublicContact | null> {
  const rows = await prisma.$queryRaw<
    Array<{
      business_name: string | null;
      owner_first_name: string | null;
      slug: string | null;
      storefront_enabled: boolean;
      external_phone: string | null;
      account_phone: string | null;
      account_email: string | null;
    }>
  >(Prisma.sql`
    SELECT
      pp.business_name,
      u.first_name        AS owner_first_name,
      pp.slug,
      pp.storefront_enabled,
      pp.external_phone,
      u.phone             AS account_phone,
      u.email             AS account_email
    FROM public.provider_profiles pp
    JOIN public.users u ON u.id = pp.user_id
    WHERE pp.id = ${tenantId}::uuid
    LIMIT 1
  `);

  if (rows.length === 0) return null;
  const r = rows[0]!;

  // A live booking page only exists when the provider enabled the storefront
  // and reserved a slug. Otherwise sending the link would 404 the homeowner.
  const bookingUrl = r.storefront_enabled ? buildBookingUrl(r.slug) : null;

  // external_phone is the intended public contact number; fall back to the
  // owner's account phone (same value at onboarding) when it was cleared.
  const phone = r.external_phone?.trim() || r.account_phone?.trim() || null;

  return {
    businessName: r.business_name,
    ownerFirstName: r.owner_first_name,
    bookingUrl,
    phone,
    email: r.account_email?.trim() || null,
  };
}

// ─── BookingRow ───────────────────────────────────────────────────────────────

export type BookingRow = {
  id: string;
  status: string;
  scheduledAt: Date;
  estimatedDurationMin: number | null;
  customerFirstName: string | null;
  customerLastName: string | null;
  customerPhone: string | null;
  addressLine1: string;
  city: string;
  state: string;
  zip: string;
  quotedAmountCents: number | null;
  serviceCategoryName: string | null;
};

type RawBookingRow = {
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
};

function mapBookingRows(rows: RawBookingRow[]): BookingRow[] {
  return rows.map((r) => ({
    id: r.id,
    status: r.status,
    scheduledAt: new Date(r.scheduled_at),
    estimatedDurationMin:
      r.estimated_duration_min !== null ? Number(r.estimated_duration_min) : null,
    customerFirstName: r.customer_first_name,
    customerLastName: r.customer_last_name,
    customerPhone: r.customer_phone,
    addressLine1: r.address_line_1,
    city: r.city,
    state: r.state,
    zip: r.zip,
    quotedAmountCents:
      r.quoted_amount_cents !== null ? Number(r.quoted_amount_cents) : null,
    serviceCategoryName: r.service_category_name,
  }));
}

// COALESCE profile/user contact with denormalized booking fields so
// import/storefront/manual jobs (customer_name/phone/email on bookings,
// no customer_profiles row) still surface a name/phone in schedule tools ,
// same fallback Village GET /api/jobs uses.
const BOOKING_SELECT = Prisma.sql`
  SELECT
    b.id,
    b.status,
    b.scheduled_at,
    b.estimated_duration_min,
    COALESCE(u.first_name, b.customer_name)  AS customer_first_name,
    u.last_name                              AS customer_last_name,
    COALESCE(u.phone, b.customer_phone)      AS customer_phone,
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
`;

export async function getTodaysBookings(
  tenantId: string,
  now: Date,
): Promise<BookingRow[]> {
  // The provider's zone picks which date "today" is (11:30pm Friday in
  // California is still Friday). The window is that date's 00:00Z to the next
  // 00:00Z because slots are wall-clock digits; shifting it by the zone offset
  // put a 6am Pacific job on the previous day.
  const timezone = await getProviderTimezone(tenantId);
  const { dayStart, dayEnd } = wallClockTodayWindow(now, timezone);

  // Pass dates as ISO strings with explicit ::timestamptz cast. Prisma 6 does not
  // accept Date objects as $queryRaw parameters (serialized as nested JSON objects).
  const dayStartStr = dayStart.toISOString();
  const dayEndStr = dayEnd.toISOString();

  const rows = await prisma.$queryRaw<RawBookingRow[]>(Prisma.sql`
    ${BOOKING_SELECT}
    WHERE b.provider_profile_id = ${tenantId}::uuid
      AND b.scheduled_at >= ${dayStartStr}::timestamptz
      AND b.scheduled_at < ${dayEndStr}::timestamptz
      AND b.status NOT IN ('cancelled')
    ORDER BY b.scheduled_at ASC
    LIMIT 20
  `);

  return mapBookingRows(rows);
}

export async function getUpcomingBookings(
  tenantId: string,
  now: Date,
  days: number,
  /** The provider's zone: stored slots are wall-clock, so "now" is converted first. */
  timezone: string | null,
): Promise<BookingRow[]> {
  // Guard against undefined/NaN from Claude omitting the optional parameter.
  const clampedDays = Math.min(
    typeof days === "number" && !isNaN(days) ? days : 7,
    14,
  );
  const nowWall = instantToWallClock(now, timezone);
  const windowEnd = new Date(nowWall.getTime() + clampedDays * 24 * 60 * 60 * 1000);

  const nowStr = nowWall.toISOString();
  const windowEndStr = windowEnd.toISOString();

  const rows = await prisma.$queryRaw<RawBookingRow[]>(Prisma.sql`
    ${BOOKING_SELECT}
    WHERE b.provider_profile_id = ${tenantId}::uuid
      AND b.scheduled_at >= ${nowStr}::timestamptz
      AND b.scheduled_at <= ${windowEndStr}::timestamptz
      AND b.status NOT IN ('cancelled', 'completed', 'paid_out')
    ORDER BY b.scheduled_at ASC
    LIMIT 20
  `);

  return mapBookingRows(rows);
}

export async function getBookingsInRange(
  tenantId: string,
  rangeStart: Date,
  rangeEnd: Date,
): Promise<BookingRow[]> {
  const startStr = rangeStart.toISOString();
  const endStr = rangeEnd.toISOString();

  const rows = await prisma.$queryRaw<RawBookingRow[]>(Prisma.sql`
    ${BOOKING_SELECT}
    WHERE b.provider_profile_id = ${tenantId}::uuid
      AND b.scheduled_at >= ${startStr}::timestamptz
      AND b.scheduled_at <= ${endStr}::timestamptz
      AND b.status NOT IN ('cancelled', 'completed', 'paid_out')
    ORDER BY b.scheduled_at ASC
    LIMIT 50
  `);

  return mapBookingRows(rows);
}

/**
 * Every non-cancelled booking in [dayStart, dayEnd), for routing one day.
 * Unlike getBookingsInRange this keeps finished jobs (a past day's route shows
 * what was scheduled) and uses an exclusive end so the next day's midnight
 * slot is not pulled in. Callers decide which statuses belong on the road.
 */
export async function getBookingsOnDay(
  tenantId: string,
  dayStart: Date,
  dayEnd: Date,
): Promise<BookingRow[]> {
  const startStr = dayStart.toISOString();
  const endStr = dayEnd.toISOString();

  const rows = await prisma.$queryRaw<RawBookingRow[]>(Prisma.sql`
    ${BOOKING_SELECT}
    WHERE b.provider_profile_id = ${tenantId}::uuid
      AND b.scheduled_at >= ${startStr}::timestamptz
      AND b.scheduled_at < ${endStr}::timestamptz
      AND b.status NOT IN ('cancelled')
    ORDER BY b.scheduled_at ASC
    LIMIT 50
  `);

  return mapBookingRows(rows);
}

// ─── QuoteRow ─────────────────────────────────────────────────────────────────

export type QuoteRow = {
  id: string;
  token: string;
  customerName: string;
  customerPhone: string | null;
  customerEmail: string | null;
  status: string;
  totalCents: number;
  sentAt: Date | null;
  viewedAt: Date | null;
  respondedAt: Date | null;
  createdAt: Date;
  validUntil: Date | null;
};

const ALLOWED_QUOTE_STATUSES = new Set([
  "draft", "sent", "viewed", "accepted", "declined", "expired",
]);

export async function listRecentQuotes(
  tenantId: string,
  limit: number,
  statusFilter?: ReadonlyArray<string>,
): Promise<QuoteRow[]> {
  const clampedLimit = Math.min(limit, 20);

  const safeStatuses = statusFilter
    ? statusFilter.filter((s) => ALLOWED_QUOTE_STATUSES.has(s))
    : [];

  if (statusFilter !== undefined && safeStatuses.length === 0) return [];

  type RawRow = {
    id: string;
    token: string;
    customer_name: string;
    customer_phone: string | null;
    customer_email: string | null;
    status: string;
    total_cents: number;
    sent_at: Date | null;
    viewed_at: Date | null;
    responded_at: Date | null;
    created_at: Date;
    valid_until: Date | null;
  };

  let rows: RawRow[];
  if (safeStatuses.length > 0) {
    rows = await prisma.$queryRaw<RawRow[]>(Prisma.sql`
      SELECT q.id, q.token, q.customer_name, q.customer_phone, q.customer_email, q.status, q.total_cents,
             q.sent_at, q.viewed_at, q.responded_at, q.created_at, q.valid_until
      FROM public.quotes q
      WHERE q.provider_profile_id = ${tenantId}::uuid
        AND q.status = ANY(${safeStatuses}::text[])
      ORDER BY q.created_at DESC
      LIMIT ${clampedLimit}
    `);
  } else {
    rows = await prisma.$queryRaw<RawRow[]>(Prisma.sql`
      SELECT q.id, q.token, q.customer_name, q.customer_phone, q.customer_email, q.status, q.total_cents,
             q.sent_at, q.viewed_at, q.responded_at, q.created_at, q.valid_until
      FROM public.quotes q
      WHERE q.provider_profile_id = ${tenantId}::uuid
      ORDER BY q.created_at DESC
      LIMIT ${clampedLimit}
    `);
  }

  return rows.map((r) => ({
    id: r.id,
    token: r.token,
    customerName: r.customer_name,
    customerPhone: r.customer_phone,
    customerEmail: r.customer_email,
    status: r.status,
    totalCents: Number(r.total_cents),
    sentAt: r.sent_at ? new Date(r.sent_at) : null,
    viewedAt: r.viewed_at ? new Date(r.viewed_at) : null,
    respondedAt: r.responded_at ? new Date(r.responded_at) : null,
    createdAt: new Date(r.created_at),
    validUntil: r.valid_until ? new Date(r.valid_until) : null,
  }));
}

/** Every quote matching the filter (the list above returns a page). */
export async function countQuotes(
  tenantId: string,
  statusFilter?: ReadonlyArray<string>,
): Promise<number> {
  const safeStatuses = statusFilter
    ? statusFilter.filter((s) => ALLOWED_QUOTE_STATUSES.has(s))
    : [];
  if (statusFilter !== undefined && safeStatuses.length === 0) return 0;
  const [row] = await prisma.$queryRaw<Array<{ n: bigint | number }>>(Prisma.sql`
    SELECT COUNT(*) AS n FROM public.quotes q
    WHERE q.provider_profile_id = ${tenantId}::uuid
      ${safeStatuses.length > 0 ? Prisma.sql`AND q.status = ANY(${safeStatuses}::text[])` : Prisma.empty}
  `);
  return Number(row?.n ?? 0);
}

// ─── InvoiceRow ───────────────────────────────────────────────────────────────

export type InvoiceRow = {
  id: string;
  invoiceNumber: string;
  customerName: string;
  status: string;
  totalCents: number;
  sentAt: Date | null;
  paidAt: Date | null;
  createdAt: Date;
  tipCents?: number;
  /** Refunded so far; the status stays "paid". */
  refundedCents?: number;
  refundedAt?: Date | null;
};

const ALLOWED_INVOICE_STATUSES = new Set([
  "draft", "sent", "viewed", "paid", "overdue", "cancelled",
]);

export async function listRecentInvoices(
  tenantId: string,
  limit: number,
  statusFilter?: ReadonlyArray<string>,
): Promise<InvoiceRow[]> {
  const clampedLimit = Math.min(limit, 20);

  const safeStatuses = statusFilter
    ? statusFilter.filter((s) => ALLOWED_INVOICE_STATUSES.has(s))
    : [];

  if (statusFilter !== undefined && safeStatuses.length === 0) return [];

  type RawRow = {
    id: string;
    invoice_number: string;
    customer_name: string;
    status: string;
    total_cents: number;
    sent_at: Date | null;
    paid_at: Date | null;
    created_at: Date;
    tip_cents: number | null;
    refunded_cents: number | null;
    refunded_at: Date | null;
  };

  let rows: RawRow[];
  if (safeStatuses.length > 0) {
    rows = await prisma.$queryRaw<RawRow[]>(Prisma.sql`
      SELECT i.id, i.invoice_number, i.customer_name, i.status, i.total_cents,
             i.sent_at, i.paid_at, i.created_at, i.tip_cents, i.refunded_cents, i.refunded_at
      FROM public.invoices i
      WHERE i.provider_profile_id = ${tenantId}::uuid
        AND i.status = ANY(${safeStatuses}::text[])
      ORDER BY i.created_at DESC
      LIMIT ${clampedLimit}
    `);
  } else {
    rows = await prisma.$queryRaw<RawRow[]>(Prisma.sql`
      SELECT i.id, i.invoice_number, i.customer_name, i.status, i.total_cents,
             i.sent_at, i.paid_at, i.created_at, i.tip_cents, i.refunded_cents, i.refunded_at
      FROM public.invoices i
      WHERE i.provider_profile_id = ${tenantId}::uuid
      ORDER BY i.created_at DESC
      LIMIT ${clampedLimit}
    `);
  }

  return rows.map((r) => ({
    id: r.id,
    invoiceNumber: r.invoice_number,
    customerName: r.customer_name,
    status: r.status,
    totalCents: Number(r.total_cents),
    sentAt: r.sent_at ? new Date(r.sent_at) : null,
    paidAt: r.paid_at ? new Date(r.paid_at) : null,
    createdAt: new Date(r.created_at),
    tipCents: Number(r.tip_cents ?? 0),
    refundedCents: Number(r.refunded_cents ?? 0),
    refundedAt: r.refunded_at ? new Date(r.refunded_at) : null,
  }));
}

/** Every invoice matching the filter (the list above returns a page). */
export async function countInvoices(
  tenantId: string,
  statusFilter?: ReadonlyArray<string>,
): Promise<number> {
  const safeStatuses = statusFilter
    ? statusFilter.filter((s) => ALLOWED_INVOICE_STATUSES.has(s))
    : [];
  if (statusFilter !== undefined && safeStatuses.length === 0) return 0;
  const [row] = await prisma.$queryRaw<Array<{ n: bigint | number }>>(Prisma.sql`
    SELECT COUNT(*) AS n FROM public.invoices i
    WHERE i.provider_profile_id = ${tenantId}::uuid
      ${safeStatuses.length > 0 ? Prisma.sql`AND i.status = ANY(${safeStatuses}::text[])` : Prisma.empty}
  `);
  return Number(row?.n ?? 0);
}

// ─── CustomerRecord ───────────────────────────────────────────────────────────

/** Where a lookup hit came from in the unified resolver waterfall. */
export type CustomerLookupSource = "booking" | "actor" | "crm";

export type CustomerRecord = {
  customerProfileId: string | null;
  /** CRM `public.customers.id` when the hit came from (or is) the CRM table. */
  crmCustomerId: string | null;
  /** `comms.actors.id` when the hit came from the actors fallback. */
  actorId?: string | null;
  userId: string | null;
  firstName: string | null;
  lastName: string | null;
  phone: string | null;
  email: string | null;
  addressLine1: string | null;
  city: string | null;
  state: string | null;
  zip: string | null;
  bookingsWithThisProvider: number;
  lastBookingAt: Date | null;
  lastInvoiceStatus: string | null;
  /**
   * Earliest open (requested/accepted/confirmed/in_progress) job linked to the
   * CRM row. scheduledAt holds wall-clock digits in UTC fields.
   */
  nextJob?: { scheduledAt: Date; amountCents: number | null; status: string } | null;
  clientNote: string | null;
  /** Provenance: booking/quote scoped hit, comms.actors, or public.customers CRM. */
  source: CustomerLookupSource;
};

type RawCustomerRow = {
  customer_profile_id: string | null;
  user_id: string | null;
  first_name: string | null;
  last_name: string | null;
  phone: string | null;
  email: string | null;
  city: string | null;
  state: string | null;
  bookings_count: number;
  last_booking_at: Date | null;
  last_invoice_status: string | null;
  client_note: string | null;
};

function mapCustomerRows(
  rows: RawCustomerRow[],
  source: CustomerLookupSource,
): CustomerRecord[] {
  return rows.map((r) => ({
    customerProfileId: r.customer_profile_id,
    crmCustomerId: null,
    userId: r.user_id,
    firstName: r.first_name,
    lastName: r.last_name,
    phone: r.phone,
    email: r.email,
    addressLine1: null,
    city: r.city,
    state: r.state,
    zip: null,
    bookingsWithThisProvider: Number(r.bookings_count),
    lastBookingAt: r.last_booking_at ? new Date(r.last_booking_at) : null,
    lastInvoiceStatus: r.last_invoice_status ?? null,
    clientNote: r.client_note ?? null,
    source,
  }));
}

/** Split a CRM single-field `name` into first/last for CustomerRecord. */
function splitCrmName(name: string): { firstName: string | null; lastName: string | null } {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return { firstName: null, lastName: null };
  if (parts.length === 1) return { firstName: parts[0]!, lastName: null };
  return { firstName: parts[0]!, lastName: parts.slice(1).join(" ") };
}

// Common CTE that scopes users to those who have at least one booking or quote
// with this provider. Prevents leaking arbitrary public.users rows.
const CUSTOMER_BASE = (tenantId: string) => Prisma.sql`
  WITH scoped_customers AS (
    SELECT DISTINCT cp.id AS cp_id, u.id AS u_id
    FROM public.customer_profiles cp
    JOIN public.users u ON u.id = cp.user_id
    WHERE EXISTS (
      SELECT 1 FROM public.bookings b
      WHERE b.provider_profile_id = ${tenantId}::uuid
        AND b.customer_profile_id = cp.id
    ) OR EXISTS (
      SELECT 1 FROM public.quotes q
      WHERE q.provider_profile_id = ${tenantId}::uuid
        AND q.customer_profile_id = cp.id
    )
  )
`;

/**
 * Unified customer resolver. Search order (first non-empty wins):
 *   1. Scoped booking/quote customers (public.customer_profiles for this tenant)
 *   2. comms.actors who participated in this tenant's conversations
 *   3. public.customers CRM rows for this tenant (name/phone/email ILIKE)
 * Caps at 5 results; multi-match callers should present a numbered pick list.
 */
export async function lookupCustomer(
  tenantId: string,
  query: { phone?: string; email?: string; name?: string },
): Promise<CustomerRecord[]> {
  const { phone, email, name } = query;

  // Run separate queries for each provided search key, then deduplicate by user_id.
  const resultSets: RawCustomerRow[][] = [];

  if (phone) {
    const rows = await prisma.$queryRaw<RawCustomerRow[]>(Prisma.sql`
      ${CUSTOMER_BASE(tenantId)}
      SELECT cp.id AS customer_profile_id, u.id AS user_id,
             u.first_name, u.last_name, u.phone, u.email, cp.city, cp.state,
             (SELECT COUNT(*)::int FROM public.bookings b
              WHERE b.provider_profile_id = ${tenantId}::uuid AND b.customer_profile_id = cp.id)
               AS bookings_count,
             (SELECT MAX(b2.scheduled_at) FROM public.bookings b2
              WHERE b2.provider_profile_id = ${tenantId}::uuid AND b2.customer_profile_id = cp.id)
               AS last_booking_at,
             (SELECT i.status FROM public.invoices i
              WHERE i.provider_profile_id = ${tenantId}::uuid AND i.customer_profile_id = cp.id
              ORDER BY i.created_at DESC LIMIT 1) AS last_invoice_status,
             cn.note AS client_note
      FROM scoped_customers sc
      JOIN public.customer_profiles cp ON cp.id = sc.cp_id
      JOIN public.users u ON u.id = sc.u_id
      LEFT JOIN public.client_notes cn
             ON cn.provider_profile_id = ${tenantId}::uuid AND cn.customer_user_id = u.id
      WHERE u.phone = ${phone}
      LIMIT 5
    `);
    resultSets.push(rows);
  }

  if (email) {
    const rows = await prisma.$queryRaw<RawCustomerRow[]>(Prisma.sql`
      ${CUSTOMER_BASE(tenantId)}
      SELECT cp.id AS customer_profile_id, u.id AS user_id,
             u.first_name, u.last_name, u.phone, u.email, cp.city, cp.state,
             (SELECT COUNT(*)::int FROM public.bookings b
              WHERE b.provider_profile_id = ${tenantId}::uuid AND b.customer_profile_id = cp.id)
               AS bookings_count,
             (SELECT MAX(b2.scheduled_at) FROM public.bookings b2
              WHERE b2.provider_profile_id = ${tenantId}::uuid AND b2.customer_profile_id = cp.id)
               AS last_booking_at,
             (SELECT i.status FROM public.invoices i
              WHERE i.provider_profile_id = ${tenantId}::uuid AND i.customer_profile_id = cp.id
              ORDER BY i.created_at DESC LIMIT 1) AS last_invoice_status,
             cn.note AS client_note
      FROM scoped_customers sc
      JOIN public.customer_profiles cp ON cp.id = sc.cp_id
      JOIN public.users u ON u.id = sc.u_id
      LEFT JOIN public.client_notes cn
             ON cn.provider_profile_id = ${tenantId}::uuid AND cn.customer_user_id = u.id
      WHERE LOWER(u.email) = LOWER(${email})
      LIMIT 5
    `);
    resultSets.push(rows);
  }

  if (name) {
    const pattern = `%${name}%`;
    const rows = await prisma.$queryRaw<RawCustomerRow[]>(Prisma.sql`
      ${CUSTOMER_BASE(tenantId)}
      SELECT cp.id AS customer_profile_id, u.id AS user_id,
             u.first_name, u.last_name, u.phone, u.email, cp.city, cp.state,
             (SELECT COUNT(*)::int FROM public.bookings b
              WHERE b.provider_profile_id = ${tenantId}::uuid AND b.customer_profile_id = cp.id)
               AS bookings_count,
             (SELECT MAX(b2.scheduled_at) FROM public.bookings b2
              WHERE b2.provider_profile_id = ${tenantId}::uuid AND b2.customer_profile_id = cp.id)
               AS last_booking_at,
             (SELECT i.status FROM public.invoices i
              WHERE i.provider_profile_id = ${tenantId}::uuid AND i.customer_profile_id = cp.id
              ORDER BY i.created_at DESC LIMIT 1) AS last_invoice_status,
             cn.note AS client_note
      FROM scoped_customers sc
      JOIN public.customer_profiles cp ON cp.id = sc.cp_id
      JOIN public.users u ON u.id = sc.u_id
      LEFT JOIN public.client_notes cn
             ON cn.provider_profile_id = ${tenantId}::uuid AND cn.customer_user_id = u.id
      WHERE u.first_name ILIKE ${pattern}
         OR u.last_name ILIKE ${pattern}
         OR (u.first_name || ' ' || u.last_name) ILIKE ${pattern}
      LIMIT 5
    `);
    resultSets.push(rows);
  }

  // Deduplicate by user_id, preserving first-seen order.
  const seen = new Set<string | null>();
  const merged: RawCustomerRow[] = [];
  for (const rows of resultSets) {
    for (const row of rows) {
      const key = row.user_id ?? row.customer_profile_id;
      if (!seen.has(key)) {
        seen.add(key);
        merged.push(row);
      }
    }
  }

  if (merged.length > 0) {
    return mapCustomerRows(merged.slice(0, 5), "booking");
  }

  // Fallback 1: comms.actors who have messaged this tenant but have no booking/quote yet.
  const actorHits = await lookupCustomerFromActors(tenantId, query);
  if (actorHits.length > 0) {
    return actorHits;
  }

  // Fallback 2: public.customers CRM rows for this tenant (imported / manually added).
  return lookupCustomerFromCrm(tenantId, query);
}

export async function lookupCustomerFromActors(
  tenantId: string,
  query: { phone?: string; email?: string; name?: string },
): Promise<CustomerRecord[]> {
  const { phone, email, name } = query;

  type RawActorRow = {
    id: string;
    linked_user_id: string | null;
    first_name: string | null;
    last_name: string | null;
    phone_e164: string | null;
    email: string | null;
  };

  let rows: RawActorRow[] = [];

  if (phone) {
    const digits = phone.replace(/\D/g, "");
    if (digits.length >= 10) {
      // E.164 and national numbers share the last 10 digits.
      const last10 = digits.slice(-10);
      rows = await prisma.$queryRaw<RawActorRow[]>(Prisma.sql`
        SELECT a.id, a.linked_user_id, a.first_name, a.last_name, a.phone_e164, a.email
        FROM comms.actors a
        WHERE a.kind = 'homeowner'
          AND RIGHT(REGEXP_REPLACE(COALESCE(a.phone_e164, ''), '[^0-9]', '', 'g'), 10) = ${last10}
        LIMIT 5
      `);
    } else if (digits.length >= 3) {
      const fragment = `%${digits}%`;
      rows = await prisma.$queryRaw<RawActorRow[]>(Prisma.sql`
        SELECT a.id, a.linked_user_id, a.first_name, a.last_name, a.phone_e164, a.email
        FROM comms.actors a
        WHERE a.kind = 'homeowner'
          AND a.phone_e164 LIKE ${fragment}
        LIMIT 5
      `);
    }
  }

  if (rows.length === 0 && email) {
    rows = await prisma.$queryRaw<RawActorRow[]>(Prisma.sql`
      SELECT a.id, a.linked_user_id, a.first_name, a.last_name, a.phone_e164, a.email
      FROM comms.actors a
      WHERE LOWER(a.email) = LOWER(${email})
        AND a.kind = 'homeowner'
      LIMIT 5
    `);
  }

  if (rows.length === 0 && name) {
    const pattern = `%${name}%`;
    rows = await prisma.$queryRaw<RawActorRow[]>(Prisma.sql`
      SELECT a.id, a.linked_user_id, a.first_name, a.last_name, a.phone_e164, a.email
      FROM comms.actors a
      WHERE a.kind = 'homeowner'
        AND (
          a.first_name ILIKE ${pattern}
          OR a.last_name ILIKE ${pattern}
          OR (a.first_name || ' ' || a.last_name) ILIKE ${pattern}
        )
      LIMIT 5
    `);
  }

  // Scope to actors who have participated in conversations belonging to this tenant.
  const tenantScoped: RawActorRow[] = [];
  for (const r of rows) {
    const inTenant = await prisma.$queryRaw<Array<{ id: string }>>(Prisma.sql`
      SELECT cp.id FROM comms.conversation_participants cp
      JOIN comms.conversations c ON c.id = cp.conversation_id
      WHERE cp.actor_id = ${r.id}::uuid
        AND c.tenant_id = ${tenantId}::uuid
      LIMIT 1
    `);
    if (inTenant.length > 0) tenantScoped.push(r);
  }

  return tenantScoped.slice(0, 5).map((r) => ({
    customerProfileId: null,
    crmCustomerId: null,
    actorId: r.id,
    userId: r.linked_user_id,
    firstName: r.first_name,
    lastName: r.last_name,
    phone: r.phone_e164,
    email: r.email,
    addressLine1: null,
    city: null,
    state: null,
    zip: null,
    bookingsWithThisProvider: 0,
    lastBookingAt: null,
    lastInvoiceStatus: null,
    clientNote: null,
    source: "actor" as const,
  }));
}

// CRM rows plus the job history linked to them by bookings.customer_id /
// invoices.customer_id. Dashboard and agent-created jobs for a saved customer
// carry only that CRM id (no customer_profile_id), so without these subqueries
// a customer booked a minute ago reads as "no jobs yet" and the agent refuses
// to touch the job.
const CRM_CUSTOMER_SELECT = (tenantId: string) => Prisma.sql`
  SELECT c.id, c.name, c.phone, c.email, c.address_line1, c.city, c.state, c.zip, c.notes,
         (SELECT COUNT(*)::int FROM public.bookings b
          WHERE b.provider_profile_id = ${tenantId}::uuid AND b.customer_id = c.id
            AND b.status::text <> 'cancelled')
           AS bookings_count,
         (SELECT MAX(b2.scheduled_at) FROM public.bookings b2
          WHERE b2.provider_profile_id = ${tenantId}::uuid AND b2.customer_id = c.id
            AND b2.status::text <> 'cancelled')
           AS last_booking_at,
         (SELECT i.status::text FROM public.invoices i
          WHERE i.provider_profile_id = ${tenantId}::uuid AND i.customer_id = c.id
          ORDER BY i.created_at DESC LIMIT 1)
           AS last_invoice_status,
         nb.scheduled_at AS next_job_at,
         nb.quoted_amount_cents AS next_job_amount_cents,
         nb.status AS next_job_status
  FROM public.customers c
  LEFT JOIN LATERAL (
    SELECT b3.scheduled_at, b3.quoted_amount_cents, b3.status::text AS status
    FROM public.bookings b3
    WHERE b3.provider_profile_id = ${tenantId}::uuid AND b3.customer_id = c.id
      AND b3.status::text IN ('requested', 'accepted', 'confirmed', 'in_progress')
    ORDER BY b3.scheduled_at ASC
    LIMIT 1
  ) nb ON true
`;

/**
 * Search public.customers CRM rows for this tenant by name/phone/email (ILIKE).
 * Used when booking/quote scoped lookup and actors fallback both miss.
 */
export async function lookupCustomerFromCrm(
  tenantId: string,
  query: { phone?: string; email?: string; name?: string; address?: string },
): Promise<CustomerRecord[]> {
  const { phone, email, name, address } = query;

  type RawCrmRow = {
    id: string;
    name: string;
    phone: string | null;
    email: string | null;
    address_line1: string | null;
    city: string | null;
    state: string | null;
    zip: string | null;
    notes: string | null;
    bookings_count: number | null;
    last_booking_at: Date | null;
    last_invoice_status: string | null;
    next_job_at: Date | null;
    next_job_amount_cents: number | null;
    next_job_status: string | null;
  };

  const resultSets: RawCrmRow[][] = [];

  if (phone) {
    const pattern = `%${phone}%`;
    const rows = await prisma.$queryRaw<RawCrmRow[]>(Prisma.sql`
      ${CRM_CUSTOMER_SELECT(tenantId)}
      WHERE c.provider_profile_id = ${tenantId}::uuid
        AND c.phone ILIKE ${pattern}
      LIMIT 5
    `);
    resultSets.push(rows);
  }

  if (email) {
    const pattern = `%${email}%`;
    const rows = await prisma.$queryRaw<RawCrmRow[]>(Prisma.sql`
      ${CRM_CUSTOMER_SELECT(tenantId)}
      WHERE c.provider_profile_id = ${tenantId}::uuid
        AND c.email ILIKE ${pattern}
      LIMIT 5
    `);
    resultSets.push(rows);
  }

  if (name) {
    const pattern = `%${name}%`;
    const rows = await prisma.$queryRaw<RawCrmRow[]>(Prisma.sql`
      ${CRM_CUSTOMER_SELECT(tenantId)}
      WHERE c.provider_profile_id = ${tenantId}::uuid
        AND c.name ILIKE ${pattern}
      LIMIT 5
    `);
    resultSets.push(rows);
  }

  if (address) {
    const pattern = `%${address}%`;
    const rows = await prisma.$queryRaw<RawCrmRow[]>(Prisma.sql`
      ${CRM_CUSTOMER_SELECT(tenantId)}
      WHERE c.provider_profile_id = ${tenantId}::uuid
        AND (
          c.address_line1 ILIKE ${pattern}
          OR c.city ILIKE ${pattern}
        )
      LIMIT 5
    `);
    resultSets.push(rows);
  }

  const seen = new Set<string>();
  const merged: RawCrmRow[] = [];
  for (const rows of resultSets) {
    for (const row of rows) {
      if (!seen.has(row.id)) {
        seen.add(row.id);
        merged.push(row);
      }
    }
  }

  return merged.slice(0, 5).map((r) => {
    const { firstName, lastName } = splitCrmName(r.name);
    return {
      customerProfileId: null,
      crmCustomerId: r.id,
      userId: null,
      firstName,
      lastName,
      phone: r.phone,
      email: r.email,
      addressLine1: r.address_line1,
      city: r.city,
      state: r.state,
      zip: r.zip,
      bookingsWithThisProvider: Number(r.bookings_count ?? 0),
      lastBookingAt: r.last_booking_at ? new Date(r.last_booking_at) : null,
      lastInvoiceStatus: r.last_invoice_status ?? null,
      nextJob: r.next_job_at
        ? {
            scheduledAt: new Date(r.next_job_at),
            amountCents:
              r.next_job_amount_cents !== null ? Number(r.next_job_amount_cents) : null,
            status: r.next_job_status ?? "accepted",
          }
        : null,
      clientNote: r.notes,
      source: "crm" as const,
    };
  });
}

/**
 * Cheap read-only resolve of an existing CustomerProfile by email and/or phone.
 * Never mints shadow users (unlike Village `resolveCustomerProfileId`).
 * Returns null when neither identifier is present or no profile matches.
 */
export async function findExistingCustomerProfileId(opts: {
  email?: string | null;
  phone?: string | null;
}): Promise<string | null> {
  const email = opts.email?.trim().toLowerCase() || null;
  const phoneRaw = opts.phone?.trim() || null;
  if (!email && !phoneRaw) return null;

  // Digits (+ optional leading +) so "404-555-0101" can still hit users.phone.
  let phone: string | null = null;
  if (phoneRaw) {
    const hasPlus = phoneRaw.startsWith("+");
    const digits = phoneRaw.replace(/\D/g, "");
    phone = digits ? (hasPlus ? `+${digits}` : digits) : null;
  }

  const rows = await prisma.$queryRaw<Array<{ id: string }>>(Prisma.sql`
    SELECT cp.id
    FROM public.customer_profiles cp
    JOIN public.users u ON u.id = cp.user_id
    WHERE (
      (${email}::text IS NOT NULL AND lower(u.email) = ${email})
      OR (${phone}::text IS NOT NULL AND u.phone = ${phone})
    )
    LIMIT 1
  `);
  return rows[0]?.id ?? null;
}

// ─── Known-contact phone lookup ───────────────────────────────────────────────
//
// Powers the known-contacts reachability policy: a customer is SMS-reachable if
// they have a phone number on file that is tied to THIS tenant. We gather every
// candidate phone we can prove belongs to this tenant's relationship with the
// customer, in priority order:
//   1. the linked user's account phone (public.users.phone); only when that
//      user is actually a customer of this tenant (has a booking/quote here)
//   2. denormalized customer_phone on this tenant's bookings / quotes / invoices
//      for that user
//   3. public.customers CRM rows for this tenant matched by the customer's email
//
// Every branch is scoped by provider_profile_id = tenantId, so no other
// tenant's data can leak. Phones are returned raw (un-normalized); the caller
// normalizes and de-dupes.
export async function findTenantCustomerPhones(
  tenantId: string,
  opts: { linkedUserId?: string | null; email?: string | null },
): Promise<string[]> {
  const { linkedUserId, email } = opts;
  const phones: string[] = [];

  if (linkedUserId) {
    const rows = await prisma.$queryRaw<Array<{ phone: string | null; pri: number }>>(Prisma.sql`
      SELECT phone, pri FROM (
        SELECT u.phone AS phone, 1 AS pri
        FROM public.users u
        WHERE u.id = ${linkedUserId}::uuid
          AND u.phone IS NOT NULL
          AND (
            EXISTS (
              SELECT 1 FROM public.bookings b
              JOIN public.customer_profiles cp ON cp.id = b.customer_profile_id
              WHERE b.provider_profile_id = ${tenantId}::uuid AND cp.user_id = u.id
            )
            OR EXISTS (
              SELECT 1 FROM public.quotes q
              JOIN public.customer_profiles cp ON cp.id = q.customer_profile_id
              WHERE q.provider_profile_id = ${tenantId}::uuid AND cp.user_id = u.id
            )
          )

        UNION ALL
        SELECT b.customer_phone AS phone, 2 AS pri
        FROM public.bookings b
        JOIN public.customer_profiles cp ON cp.id = b.customer_profile_id
        WHERE b.provider_profile_id = ${tenantId}::uuid
          AND cp.user_id = ${linkedUserId}::uuid
          AND b.customer_phone IS NOT NULL

        UNION ALL
        SELECT q.customer_phone AS phone, 3 AS pri
        FROM public.quotes q
        JOIN public.customer_profiles cp ON cp.id = q.customer_profile_id
        WHERE q.provider_profile_id = ${tenantId}::uuid
          AND cp.user_id = ${linkedUserId}::uuid
          AND q.customer_phone IS NOT NULL

        UNION ALL
        SELECT i.customer_phone AS phone, 4 AS pri
        FROM public.invoices i
        JOIN public.customer_profiles cp ON cp.id = i.customer_profile_id
        WHERE i.provider_profile_id = ${tenantId}::uuid
          AND cp.user_id = ${linkedUserId}::uuid
          AND i.customer_phone IS NOT NULL
      ) candidates
      ORDER BY pri ASC
      LIMIT 10
    `);
    for (const r of rows) {
      if (r.phone) phones.push(r.phone);
    }
  }

  if (email) {
    const rows = await prisma.$queryRaw<Array<{ phone: string | null }>>(Prisma.sql`
      SELECT phone FROM public.customers
      WHERE provider_profile_id = ${tenantId}::uuid
        AND phone IS NOT NULL
        AND LOWER(email) = LOWER(${email})
      LIMIT 5
    `);
    for (const r of rows) {
      if (r.phone) phones.push(r.phone);
    }
  }

  return phones;
}

/**
 * Collect denormalized emails for a customer tied to this tenant; mirrors
 * findTenantCustomerPhones so reachability/invite flows can use quote/CRM
 * emails even when comms.actors.email is still empty.
 */
export async function findTenantCustomerEmails(
  tenantId: string,
  opts: { linkedUserId?: string | null; phone?: string | null },
): Promise<string[]> {
  const { linkedUserId, phone } = opts;
  const emails: string[] = [];

  if (linkedUserId) {
    const rows = await prisma.$queryRaw<Array<{ email: string | null; pri: number }>>(Prisma.sql`
      SELECT email, pri FROM (
        SELECT u.email AS email, 1 AS pri
        FROM public.users u
        WHERE u.id = ${linkedUserId}::uuid
          AND u.email IS NOT NULL
          AND (
            EXISTS (
              SELECT 1 FROM public.bookings b
              JOIN public.customer_profiles cp ON cp.id = b.customer_profile_id
              WHERE b.provider_profile_id = ${tenantId}::uuid AND cp.user_id = u.id
            )
            OR EXISTS (
              SELECT 1 FROM public.quotes q
              JOIN public.customer_profiles cp ON cp.id = q.customer_profile_id
              WHERE q.provider_profile_id = ${tenantId}::uuid AND cp.user_id = u.id
            )
          )

        UNION ALL
        SELECT b.customer_email AS email, 2 AS pri
        FROM public.bookings b
        JOIN public.customer_profiles cp ON cp.id = b.customer_profile_id
        WHERE b.provider_profile_id = ${tenantId}::uuid
          AND cp.user_id = ${linkedUserId}::uuid
          AND b.customer_email IS NOT NULL

        UNION ALL
        SELECT q.customer_email AS email, 3 AS pri
        FROM public.quotes q
        JOIN public.customer_profiles cp ON cp.id = q.customer_profile_id
        WHERE q.provider_profile_id = ${tenantId}::uuid
          AND cp.user_id = ${linkedUserId}::uuid
          AND q.customer_email IS NOT NULL

        UNION ALL
        SELECT i.customer_email AS email, 4 AS pri
        FROM public.invoices i
        JOIN public.customer_profiles cp ON cp.id = i.customer_profile_id
        WHERE i.provider_profile_id = ${tenantId}::uuid
          AND cp.user_id = ${linkedUserId}::uuid
          AND i.customer_email IS NOT NULL
      ) candidates
      ORDER BY pri ASC
      LIMIT 10
    `);
    for (const r of rows) {
      if (r.email) emails.push(r.email);
    }
  }

  if (phone) {
    const rows = await prisma.$queryRaw<Array<{ email: string | null }>>(Prisma.sql`
      SELECT email FROM (
        SELECT email, 1 AS pri FROM public.customers
        WHERE provider_profile_id = ${tenantId}::uuid
          AND email IS NOT NULL
          AND phone = ${phone}

        UNION ALL
        SELECT customer_email AS email, 2 AS pri FROM public.quotes
        WHERE provider_profile_id = ${tenantId}::uuid
          AND customer_email IS NOT NULL
          AND customer_phone = ${phone}

        UNION ALL
        SELECT customer_email AS email, 3 AS pri FROM public.invoices
        WHERE provider_profile_id = ${tenantId}::uuid
          AND customer_email IS NOT NULL
          AND customer_phone = ${phone}
      ) candidates
      ORDER BY pri ASC
      LIMIT 5
    `);
    for (const r of rows) {
      if (r.email) emails.push(r.email);
    }
  }

  return emails;
}

/** Most recent non-null customer_email on a quote for this tenant + name. */
export async function findRecentQuoteEmailByCustomerName(
  tenantId: string,
  customerName: string,
): Promise<string | null> {
  const trimmed = customerName.trim();
  if (!trimmed) return null;

  const rows = await prisma.$queryRaw<Array<{ customer_email: string }>>(Prisma.sql`
    SELECT customer_email
    FROM public.quotes
    WHERE provider_profile_id = ${tenantId}::uuid
      AND customer_email IS NOT NULL
      AND customer_email <> ''
      AND LOWER(customer_name) = LOWER(${trimmed})
    ORDER BY created_at DESC
    LIMIT 1
  `);
  return rows[0]?.customer_email ?? null;
}

// ─── ServiceMenu ──────────────────────────────────────────────────────────────

export type ServiceMenuItem =
  | {
      kind: "offering";
      id: string;
      categoryName: string;
      rateCents: number;
      rateType: string;
      description: string | null;
      isActive: boolean;
    }
  | {
      kind: "service";
      id: string;
      name: string;
      pricingType: string;
      basePriceCents: number;
      unitLabel: string | null;
      estimatedDurationMin: number | null;
      isActive: boolean;
    };

export async function getServiceMenu(tenantId: string): Promise<ServiceMenuItem[]> {
  const [offeringRows, serviceRows] = await Promise.all([
    prisma.$queryRaw<
      Array<{
        id: string;
        category_name: string;
        rate_cents: number;
        rate_type: string;
        description: string | null;
        is_active: boolean;
      }>
    >(Prisma.sql`
      SELECT so.id, sc.name AS category_name, so.rate_cents, so.rate_type,
             so.description, so.is_active
      FROM public.service_offerings so
      JOIN public.service_categories sc ON sc.id = so.service_category_id
      WHERE so.provider_profile_id = ${tenantId}::uuid
      ORDER BY so.is_active DESC, sc.name ASC
    `),
    prisma.$queryRaw<
      Array<{
        id: string;
        name: string;
        pricing_type: string;
        base_price_cents: number;
        unit_label: string | null;
        estimated_duration_min: number | null;
        is_active: boolean;
      }>
    >(Prisma.sql`
      SELECT ps.id, ps.name, ps.pricing_type, ps.base_price_cents,
             ps.unit_label, ps.estimated_duration_min, ps.is_active
      FROM public.provider_services ps
      WHERE ps.provider_profile_id = ${tenantId}::uuid
      ORDER BY ps.is_active DESC, ps.name ASC
    `),
  ]);

  const offerings: ServiceMenuItem[] = offeringRows.map((r) => ({
    kind: "offering" as const,
    id: r.id,
    categoryName: r.category_name,
    rateCents: Number(r.rate_cents),
    rateType: r.rate_type,
    description: r.description,
    isActive: Boolean(r.is_active),
  }));

  const services: ServiceMenuItem[] = serviceRows.map((r) => ({
    kind: "service" as const,
    id: r.id,
    name: r.name,
    pricingType: r.pricing_type,
    basePriceCents: Number(r.base_price_cents),
    unitLabel: r.unit_label,
    estimatedDurationMin:
      r.estimated_duration_min !== null ? Number(r.estimated_duration_min) : null,
    isActive: Boolean(r.is_active),
  }));

  return [...offerings, ...services];
}

// ─── AvailabilitySlot ─────────────────────────────────────────────────────────

export type AvailabilitySlot = {
  dayOfWeek: number;
  startTime: string;
  endTime: string;
  isActive: boolean;
  bufferMinutes: number;
};

function formatTimeFromDate(d: Date): string {
  const hh = String(d.getUTCHours()).padStart(2, "0");
  const mm = String(d.getUTCMinutes()).padStart(2, "0");
  return `${hh}:${mm}`;
}

export async function getRecurringAvailability(
  tenantId: string,
): Promise<AvailabilitySlot[]> {
  const rows = await prisma.$queryRaw<
    Array<{
      day_of_week: number;
      start_time: Date;
      end_time: Date;
      is_active: boolean;
      buffer_minutes: number;
    }>
  >(Prisma.sql`
    SELECT day_of_week, start_time, end_time, is_active, buffer_minutes
    FROM public.availability
    WHERE provider_profile_id = ${tenantId}::uuid
    ORDER BY day_of_week ASC, start_time ASC
  `);

  return rows.map((r) => ({
    dayOfWeek: Number(r.day_of_week),
    startTime: formatTimeFromDate(new Date(r.start_time)),
    endTime: formatTimeFromDate(new Date(r.end_time)),
    isActive: Boolean(r.is_active),
    bufferMinutes: Number(r.buffer_minutes ?? 15),
  }));
}

// ─── CrewRosterEntry ──────────────────────────────────────────────────────────

export type CrewRosterEntry = {
  id: string;
  name: string;
  phone: string | null;
  email: string | null;
  isActive: boolean;
};

export async function getCrewRoster(
  tenantId: string,
): Promise<CrewRosterEntry[]> {
  // Reads public.crew_members (the provider's own employees), NOT comms.crew_members
  // (Village's actor-mapping table, used for the crew_dm agent).
  const rows = await prisma.$queryRaw<
    Array<{
      id: string;
      name: string;
      phone: string | null;
      email: string | null;
      is_active: boolean;
    }>
  >(Prisma.sql`
    SELECT id, name, phone, email, is_active
    FROM public.crew_members
    WHERE provider_profile_id = ${tenantId}::uuid
    ORDER BY is_active DESC, name ASC
  `);

  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    phone: r.phone,
    email: r.email,
    isActive: Boolean(r.is_active),
  }));
}

// Crew payroll (owed vs paid) is not derived here: get_crew_payroll asks
// Village (src/lib/crew/village-crew.ts) so text, app and Claude agree.

// ─── EarningsSnapshot ─────────────────────────────────────────────────────────

export type EarningsSnapshot = {
  windowStart: Date;
  windowEnd: Date;
  bookingsCompleted: number;
  grossCents: number;
  payoutCents: number;
  invoicesPaidCount: number;
  invoicesPaidTotalCents: number;
};

export async function getEarningsSnapshot(
  tenantId: string,
  windowStart: Date,
  windowEnd: Date,
): Promise<EarningsSnapshot> {
  const [bookingRows, invoiceRows] = await Promise.all([
    prisma.$queryRaw<
      Array<{
        bookings_completed: number;
        gross_cents: number;
        payout_cents: number;
      }>
    >(Prisma.sql`
      SELECT
        COUNT(*)::int                                    AS bookings_completed,
        COALESCE(SUM(total_charged_cents), 0)::int       AS gross_cents,
        COALESCE(SUM(provider_payout_cents), 0)::int     AS payout_cents
      FROM public.bookings
      WHERE provider_profile_id = ${tenantId}::uuid
        AND status IN ('completed', 'confirmed', 'paid_out')
        AND completed_at >= ${windowStart.toISOString()}::timestamptz
        AND completed_at < ${windowEnd.toISOString()}::timestamptz
    `),
    prisma.$queryRaw<
      Array<{
        invoices_paid_count: number;
        invoices_paid_total_cents: number;
      }>
    >(Prisma.sql`
      SELECT
        COUNT(*)::int                                 AS invoices_paid_count,
        COALESCE(SUM(total_cents - refunded_cents), 0)::int AS invoices_paid_total_cents
      FROM public.invoices
      WHERE provider_profile_id = ${tenantId}::uuid
        AND status = 'paid'
        AND paid_at >= ${windowStart.toISOString()}::timestamptz
        AND paid_at < ${windowEnd.toISOString()}::timestamptz
    `),
  ]);

  const b = bookingRows[0] ?? {
    bookings_completed: 0,
    gross_cents: 0,
    payout_cents: 0,
  };
  const inv = invoiceRows[0] ?? {
    invoices_paid_count: 0,
    invoices_paid_total_cents: 0,
  };

  return {
    windowStart,
    windowEnd,
    bookingsCompleted: Number(b.bookings_completed),
    grossCents: Number(b.gross_cents),
    payoutCents: Number(b.payout_cents),
    invoicesPaidCount: Number(inv.invoices_paid_count),
    invoicesPaidTotalCents: Number(inv.invoices_paid_total_cents),
  };
}

// ─── Next active booking ──────────────────────────────────────────────────────
// Used by mark_job_status and add_job_expense when the provider refers to
// "today's job", "current job", or omits a booking identifier entirely.

export async function getNextActiveBooking(
  tenantId: string,
): Promise<{ id: string; customerFirstName: string | null; scheduledAt: Date } | null> {
  const rows = await prisma.$queryRaw<
    Array<{ id: string; customer_first_name: string | null; scheduled_at: Date }>
  >(Prisma.sql`
    SELECT b.id, u.first_name AS customer_first_name, b.scheduled_at
    FROM public.bookings b
    LEFT JOIN public.customer_profiles cp ON cp.id = b.customer_profile_id
    LEFT JOIN public.users u ON u.id = cp.user_id
    WHERE b.provider_profile_id = ${tenantId}::uuid
      AND b.status IN ('accepted', 'in_progress')
    ORDER BY b.scheduled_at ASC
    LIMIT 1
  `);

  if (rows.length === 0) return null;
  const r = rows[0]!;
  return {
    id: r.id,
    customerFirstName: r.customer_first_name,
    scheduledAt: new Date(r.scheduled_at),
  };
}

// Same shape as getNextActiveBooking, but scoped to a single customer. Use this
// whenever a booking is being resolved FROM a specific customer identity (e.g.
// "Karen's job"); the tenant-wide version is only correct for "today"/"current
// job" phrasing, where the provider means whatever they're doing right now.
//
// Matches on any identifier the booking may carry, not just customer_profile_id:
// most residential customers never have a Village account, and agent- or
// dashboard-created jobs often hold only a CRM id, a name, and a phone. Scoping
// to the profile alone is what made "tell Avery I'm on my way" answer "no active
// booking found" for a job Village had itself just booked.
export async function getNextActiveBookingForCustomer(
  tenantId: string,
  identifiers: CustomerBookingIdentifiers,
): Promise<{ id: string; customerFirstName: string | null; scheduledAt: Date } | null> {
  const profileId = identifiers.customerProfileId?.trim() || null;
  const crmId = identifiers.crmCustomerId?.trim() || null;
  const name = identifiers.name?.trim() || null;
  // Stored phones vary between "+14045550101" and "4045550101", so compare the
  // last 10 digits rather than the raw string.
  const phoneDigits = identifiers.phone?.replace(/\D/g, "").slice(-10) || null;

  if (!profileId && !crmId && !name && !phoneDigits) return null;

  const rows = await prisma.$queryRaw<
    Array<{ id: string; customer_first_name: string | null; scheduled_at: Date }>
  >(Prisma.sql`
    SELECT b.id, u.first_name AS customer_first_name, b.scheduled_at
    FROM public.bookings b
    LEFT JOIN public.customer_profiles cp ON cp.id = b.customer_profile_id
    LEFT JOIN public.users u ON u.id = cp.user_id
    WHERE b.provider_profile_id = ${tenantId}::uuid
      AND b.status IN ('accepted', 'in_progress')
      AND (
        (${profileId}::uuid IS NOT NULL AND b.customer_profile_id = ${profileId}::uuid)
        OR (${crmId}::uuid IS NOT NULL AND b.customer_id = ${crmId}::uuid)
        OR (
          ${phoneDigits}::text IS NOT NULL
          AND right(regexp_replace(COALESCE(b.customer_phone, ''), '\\D', '', 'g'), 10)
              = ${phoneDigits}
        )
        OR (${name}::text IS NOT NULL AND b.customer_name ILIKE ${`%${name ?? ""}%`})
      )
    ORDER BY b.scheduled_at ASC
    LIMIT 1
  `);

  if (rows.length === 0) return null;
  const r = rows[0]!;
  return {
    id: r.id,
    customerFirstName: r.customer_first_name,
    scheduledAt: new Date(r.scheduled_at),
  };
}

// ─── Expense summary ──────────────────────────────────────────────────────────
// Used by get_expense_summary (read-only). Expense volumes per provider are
// small, so we pull the raw rows in one query and aggregate in JS rather than
// running separate GROUP BY round-trips per breakdown.

export type ExpenseSummaryCategoryBreakdown = {
  category: string;
  totalCents: number;
  count: number;
};

export type ExpenseSummaryJobBreakdown = {
  bookingId: string;
  customerFirstName: string | null;
  customerLastName: string | null;
  totalCents: number;
  count: number;
};

export type ExpenseSummary = {
  windowStart: Date;
  windowEnd: Date;
  totalCents: number;
  count: number;
  byCategory: ExpenseSummaryCategoryBreakdown[];
  byJob: ExpenseSummaryJobBreakdown[];
};

export type ExpenseSummaryFilters = {
  bookingId?: string | null;
  category?: string | null;
};

export async function getExpenseSummary(
  tenantId: string,
  windowStart: Date,
  windowEnd: Date,
  filters: ExpenseSummaryFilters = {},
): Promise<ExpenseSummary> {
  const bookingId = filters.bookingId ?? null;
  const category = filters.category ?? null;

  // expense_date is a DATE column; use inclusive calendar-day bounds so
  // through-now windows do not drop today's expenses.
  const { startStr, endStr } = inclusiveDateBounds(windowStart, windowEnd);

  const categoryFilter = category
    ? Prisma.sql`AND je.category = ${category}::"ExpenseCategory"`
    : Prisma.empty;
  const bookingFilter = bookingId
    ? Prisma.sql`AND je.booking_id = ${bookingId}::uuid`
    : Prisma.empty;

  const rows = await prisma.$queryRaw<
    Array<{
      category: string;
      booking_id: string | null;
      customer_first_name: string | null;
      customer_last_name: string | null;
      amount_cents: number;
    }>
  >(Prisma.sql`
    SELECT je.category::text AS category, je.booking_id,
           u.first_name AS customer_first_name, u.last_name AS customer_last_name,
           je.amount_cents
    FROM public.job_expenses je
    LEFT JOIN public.bookings b ON b.id = je.booking_id
    LEFT JOIN public.customer_profiles cp ON cp.id = b.customer_profile_id
    LEFT JOIN public.users u ON u.id = cp.user_id
    WHERE je.provider_profile_id = ${tenantId}::uuid
      AND je.expense_date >= ${startStr}::date
      AND je.expense_date <= ${endStr}::date
      ${categoryFilter}
      ${bookingFilter}
    ORDER BY je.expense_date DESC
  `);

  const byCategoryMap = new Map<string, ExpenseSummaryCategoryBreakdown>();
  const byJobMap = new Map<string, ExpenseSummaryJobBreakdown>();
  let totalCents = 0;

  for (const r of rows) {
    totalCents += r.amount_cents;

    const cat = byCategoryMap.get(r.category) ?? { category: r.category, totalCents: 0, count: 0 };
    cat.totalCents += r.amount_cents;
    cat.count += 1;
    byCategoryMap.set(r.category, cat);

    if (r.booking_id) {
      const job = byJobMap.get(r.booking_id) ?? {
        bookingId: r.booking_id,
        customerFirstName: r.customer_first_name,
        customerLastName: r.customer_last_name,
        totalCents: 0,
        count: 0,
      };
      job.totalCents += r.amount_cents;
      job.count += 1;
      byJobMap.set(r.booking_id, job);
    }
  }

  return {
    windowStart,
    windowEnd,
    totalCents,
    count: rows.length,
    byCategory: [...byCategoryMap.values()],
    byJob: [...byJobMap.values()],
  };
}

// ─── Customer import: dedup source ──────────────────────────────────────────────

export type ImportDedupCustomer = {
  id: string;
  name: string;
  phone: string | null;
  email: string | null;
  hasNotes: boolean;
};

/**
 * Every CRM customer row this tenant already has, for dedupe during a
 * spreadsheet import. Matched on normalized phone / lowercased email by the
 * caller. Scoped to the tenant via provider_profile_id.
 */
export async function listImportDedupCustomers(
  tenantId: string,
): Promise<ImportDedupCustomer[]> {
  const rows = await prisma.$queryRaw<
    Array<{ id: string; name: string; phone: string | null; email: string | null; has_notes: boolean }>
  >(Prisma.sql`
    SELECT id, name, phone, email, (notes IS NOT NULL AND notes <> '') AS has_notes
    FROM public.customers
    WHERE provider_profile_id = ${tenantId}::uuid
  `);
  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    phone: r.phone,
    email: r.email,
    hasNotes: Boolean(r.has_notes),
  }));
}

export type ImportBatchSummary = {
  id: string;
  filename: string;
  createdAt: Date;
  rowCounts: Record<string, number>;
};

/** The tenant's most recent import batch, or null if they've never imported. */
export async function getMostRecentImportBatch(
  tenantId: string,
): Promise<ImportBatchSummary | null> {
  const rows = await prisma.$queryRaw<
    Array<{ id: string; filename: string; created_at: Date; row_counts: unknown }>
  >(Prisma.sql`
    SELECT id, filename, created_at, row_counts
    FROM public.import_batches
    WHERE provider_profile_id = ${tenantId}::uuid
    ORDER BY created_at DESC
    LIMIT 1
  `);
  const r = rows[0];
  if (!r) return null;
  return {
    id: r.id,
    filename: r.filename,
    createdAt: new Date(r.created_at),
    rowCounts: (r.row_counts && typeof r.row_counts === "object"
      ? (r.row_counts as Record<string, number>)
      : {}),
  };
}

/** Count import-tagged rows that still exist for a batch (for undo preview). */
export async function getImportBatchRowStats(
  tenantId: string,
  batchId: string,
): Promise<{ customers: number; bookings: number }> {
  const [cust, book] = await Promise.all([
    prisma.$queryRaw<Array<{ n: number }>>(Prisma.sql`
      SELECT COUNT(*)::int AS n FROM public.customers
      WHERE provider_profile_id = ${tenantId}::uuid AND import_batch_id = ${batchId}::uuid
    `),
    prisma.$queryRaw<Array<{ n: number }>>(Prisma.sql`
      SELECT COUNT(*)::int AS n FROM public.bookings
      WHERE provider_profile_id = ${tenantId}::uuid AND import_batch_id = ${batchId}::uuid
    `),
  ]);
  return { customers: Number(cust[0]?.n ?? 0), bookings: Number(book[0]?.n ?? 0) };
}

// ─── Crew-scoped next active booking ──────────────────────────────────────────
// Resolves the crew member via comms.actors.phone_e164 → public.crew_members.phone
// (tenant-scoped), then their open crew_dispatches. Used by mark_job_status when
// ctx.role === "crew" so crew cannot act on the whole tenant schedule.

export type CrewDispatchOption = {
  dispatchId: string;
  bookingId: string | null;
  clientFirstName: string;
  scheduledAt: Date;
};

export type CrewNextActiveResult =
  | {
      status: "booking";
      bookingId: string;
      customerFirstName: string | null;
      scheduledAt: Date;
      dispatchId: string;
      crewMemberId: string;
    }
  | {
      status: "dispatch_only";
      dispatchId: string;
      customerFirstName: string | null;
      scheduledAt: Date;
      crewMemberId: string;
    }
  | {
      status: "ambiguous";
      options: CrewDispatchOption[];
      crewMemberId: string;
    }
  | {
      status: "not_found";
      reason: "no_actor_phone" | "no_crew_member" | "no_active_dispatch";
    };

/**
 * Map a comms actor to the soonest open public.crew_dispatches row for their
 * matching public.crew_members phone under this tenant.
 */
export async function getCrewNextActiveBooking(
  tenantId: string,
  actorId: string,
): Promise<CrewNextActiveResult> {
  const actors = await prisma.$queryRaw<Array<{ phone_e164: string | null }>>(Prisma.sql`
    SELECT a.phone_e164
    FROM comms.actors a
    WHERE a.id = ${actorId}::uuid
    LIMIT 1
  `);
  const phoneE164 = actors[0]?.phone_e164 ?? null;
  if (!phoneE164) {
    return { status: "not_found", reason: "no_actor_phone" };
  }

  const phoneDigits = phoneE164.replace(/\D/g, "");

  // Match E.164 or loosely-formatted public.crew_members.phone (last 10 digits).
  const members = await prisma.$queryRaw<Array<{ id: string }>>(Prisma.sql`
    SELECT cm.id
    FROM public.crew_members cm
    WHERE cm.provider_profile_id = ${tenantId}::uuid
      AND cm.is_active = true
      AND cm.phone IS NOT NULL
      AND (
        cm.phone = ${phoneE164}
        OR regexp_replace(cm.phone, '[^0-9]', '', 'g') = ${phoneDigits}
        OR right(regexp_replace(cm.phone, '[^0-9]', '', 'g'), 10)
           = right(${phoneDigits}, 10)
      )
    LIMIT 1
  `);

  if (members.length === 0) {
    return { status: "not_found", reason: "no_crew_member" };
  }
  const crewMemberId = members[0]!.id;

  const dispatches = await prisma.$queryRaw<
    Array<{
      id: string;
      booking_id: string | null;
      client_first_name: string;
      scheduled_at: Date;
    }>
  >(Prisma.sql`
    SELECT d.id, d.booking_id, d.client_first_name, d.scheduled_at
    FROM public.crew_dispatches d
    WHERE d.provider_profile_id = ${tenantId}::uuid
      AND d.crew_member_id = ${crewMemberId}::uuid
      AND d.crew_job_status <> 'completed'
    ORDER BY d.scheduled_at ASC
  `);

  if (dispatches.length === 0) {
    return { status: "not_found", reason: "no_active_dispatch" };
  }

  const distinctBookingIds = [
    ...new Set(
      dispatches
        .map((d) => d.booking_id)
        .filter((id): id is string => typeof id === "string" && id.length > 0),
    ),
  ];

  // Multiple different bookings → do not guess; ask the crew member which one.
  if (distinctBookingIds.length > 1) {
    return {
      status: "ambiguous",
      crewMemberId,
      options: dispatches.map((d) => ({
        dispatchId: d.id,
        bookingId: d.booking_id,
        clientFirstName: d.client_first_name,
        scheduledAt: new Date(d.scheduled_at),
      })),
    };
  }

  if (distinctBookingIds.length === 1) {
    const bookingId = distinctBookingIds[0]!;
    const match = dispatches.find((d) => d.booking_id === bookingId)!;
    return {
      status: "booking",
      bookingId,
      customerFirstName: match.client_first_name,
      scheduledAt: new Date(match.scheduled_at),
      dispatchId: match.id,
      crewMemberId,
    };
  }

  // Open dispatches exist but none have a booking_id; update dispatch only.
  const soonest = dispatches[0]!;
  return {
    status: "dispatch_only",
    dispatchId: soonest.id,
    customerFirstName: soonest.client_first_name,
    scheduledAt: new Date(soonest.scheduled_at),
    crewMemberId,
  };
}

/**
 * Resolve public.crew_members.id for a comms actor under this tenant.
 * Used when bookingId is already known but we still need to scope dispatch sync.
 */
export async function resolvePublicCrewMemberId(
  tenantId: string,
  actorId: string,
): Promise<string | null> {
  const actors = await prisma.$queryRaw<Array<{ phone_e164: string | null }>>(Prisma.sql`
    SELECT a.phone_e164
    FROM comms.actors a
    WHERE a.id = ${actorId}::uuid
    LIMIT 1
  `);
  const phoneE164 = actors[0]?.phone_e164 ?? null;
  if (!phoneE164) return null;

  const phoneDigits = phoneE164.replace(/\D/g, "");
  const members = await prisma.$queryRaw<Array<{ id: string }>>(Prisma.sql`
    SELECT cm.id
    FROM public.crew_members cm
    WHERE cm.provider_profile_id = ${tenantId}::uuid
      AND cm.is_active = true
      AND cm.phone IS NOT NULL
      AND (
        cm.phone = ${phoneE164}
        OR regexp_replace(cm.phone, '[^0-9]', '', 'g') = ${phoneDigits}
        OR right(regexp_replace(cm.phone, '[^0-9]', '', 'g'), 10)
           = right(${phoneDigits}, 10)
      )
    LIMIT 1
  `);
  return members[0]?.id ?? null;
}
