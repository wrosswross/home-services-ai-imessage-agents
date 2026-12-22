import { Prisma } from "@prisma/client";

import { prisma } from "@/lib/prisma";

/**
 * One job with everything that decides what to do next: its invoice, review
 * ask, crew and quote. Read from public.* (the app's tables); read only.
 */
export type JobDetail = {
  id: string;
  status: string;
  /** Wall-clock digits stored in UTC fields, like every booking time. */
  scheduledAt: Date;
  durationMin: number | null;
  customerName: string | null;
  customerPhone: string | null;
  serviceName: string | null;
  address: string | null;
  priceCents: number | null;
  completedAt: Date | null;
  quoteStatus: string | null;
  invoice: {
    id: string;
    number: string;
    status: string;
    totalCents: number;
    token: string;
    sentAt: Date | null;
    paidAt: Date | null;
    tipCents?: number;
    /** Refunded so far; the status stays "paid". */
    refundedCents?: number;
    refundedAt?: Date | null;
  } | null;
  reviewRequestedAt: Date | null;
  reviewRating: number | null;
  crewNames: string[];
};

type Row = {
  id: string;
  status: string;
  scheduled_at: Date;
  estimated_duration_min: number | null;
  customer_name: string | null;
  customer_phone: string | null;
  service_name: string | null;
  address_line_1: string | null;
  city: string | null;
  state: string | null;
  quoted_amount_cents: number | null;
  completed_at: Date | null;
  quote_status: string | null;
  invoice_id: string | null;
  invoice_number: string | null;
  invoice_status: string | null;
  invoice_total_cents: number | null;
  invoice_token: string | null;
  invoice_sent_at: Date | null;
  invoice_paid_at: Date | null;
  invoice_tip_cents: number | null;
  invoice_refunded_cents: number | null;
  invoice_refunded_at: Date | null;
  review_requested_at: Date | null;
  review_rating: number | null;
  crew_names: string[] | null;
};

const MAX_MATCHES = 5;

/**
 * Jobs for a customer, newest-relevant first. `date` (YYYY-MM-DD, the job's
 * calendar day) narrows to that day; without it, jobs closest to now come
 * first so "Bryce's job" finds this morning's visit, not one from September.
 * Finished jobs are included; cancelled ones are not.
 */
export async function findJobDetails(input: {
  tenantId: string;
  customerName?: string | null;
  bookingId?: string | null;
  date?: string | null;
  now?: Date;
}): Promise<JobDetail[]> {
  const now = input.now ?? new Date();
  const name = input.customerName?.trim();
  if (!input.bookingId && !name) return [];
  const needle = name ? `%${name}%` : null;

  const rows = await prisma.$queryRaw<Row[]>(Prisma.sql`
    SELECT
      b.id,
      b.status::text AS status,
      b.scheduled_at,
      b.estimated_duration_min,
      COALESCE(NULLIF(c.name, ''), NULLIF(TRIM(COALESCE(u.first_name, '') || ' ' || COALESCE(u.last_name, '')), ''), b.customer_name) AS customer_name,
      COALESCE(b.customer_phone, c.phone, u.phone) AS customer_phone,
      COALESCE(ps.name, NULLIF(b.custom_service_name, ''), sc.name) AS service_name,
      b.address_line_1,
      b.city,
      b.state,
      b.quoted_amount_cents,
      b.completed_at,
      q.status::text AS quote_status,
      inv.id AS invoice_id,
      inv.invoice_number,
      inv.status::text AS invoice_status,
      inv.total_cents AS invoice_total_cents,
      inv.token AS invoice_token,
      inv.sent_at AS invoice_sent_at,
      inv.paid_at AS invoice_paid_at,
      inv.tip_cents AS invoice_tip_cents,
      inv.refunded_cents AS invoice_refunded_cents,
      inv.refunded_at AS invoice_refunded_at,
      rr.sent_at AS review_requested_at,
      rv.rating AS review_rating,
      crew.names AS crew_names
    FROM public.bookings b
    LEFT JOIN public.customers c ON c.id = b.customer_id
    LEFT JOIN public.customer_profiles cp ON cp.id = b.customer_profile_id
    LEFT JOIN public.users u ON u.id = cp.user_id
    LEFT JOIN public.provider_services ps ON ps.id = b.provider_service_id
    LEFT JOIN public.service_offerings so ON so.id = b.service_offering_id
    LEFT JOIN public.service_categories sc ON sc.id = so.service_category_id
    LEFT JOIN public.quotes q ON q.id = b.quote_id
    LEFT JOIN LATERAL (
      SELECT i.id, i.invoice_number, i.status, i.total_cents, i.token, i.sent_at, i.paid_at,
             i.tip_cents, i.refunded_cents, i.refunded_at
      FROM public.invoices i
      WHERE i.booking_id = b.id AND i.status::text <> 'cancelled'
      ORDER BY i.created_at DESC
      LIMIT 1
    ) inv ON TRUE
    LEFT JOIN LATERAL (
      SELECT r.sent_at FROM public.review_requests r
      WHERE r.booking_id = b.id
      ORDER BY r.created_at DESC
      LIMIT 1
    ) rr ON TRUE
    LEFT JOIN LATERAL (
      SELECT v.rating FROM public.reviews v
      WHERE v.booking_id = b.id
      ORDER BY v.created_at DESC
      LIMIT 1
    ) rv ON TRUE
    LEFT JOIN LATERAL (
      SELECT ARRAY_AGG(cm.name ORDER BY cm.name) AS names
      FROM public.crew_dispatches cd
      JOIN public.crew_members cm ON cm.id = cd.crew_member_id
      WHERE cd.booking_id = b.id
    ) crew ON TRUE
    WHERE b.provider_profile_id = ${input.tenantId}::uuid
      AND b.status::text <> 'cancelled'
      ${input.bookingId ? Prisma.sql`AND b.id = ${input.bookingId}::uuid` : Prisma.empty}
      ${
        needle
          ? Prisma.sql`AND (
              b.customer_name ILIKE ${needle}
              OR c.name ILIKE ${needle}
              OR (COALESCE(u.first_name, '') || ' ' || COALESCE(u.last_name, '')) ILIKE ${needle}
            )`
          : Prisma.empty
      }
      ${input.date ? Prisma.sql`AND (b.scheduled_at AT TIME ZONE 'UTC')::date = ${input.date}::date` : Prisma.empty}
    ORDER BY ABS(EXTRACT(EPOCH FROM (b.scheduled_at - ${now}::timestamptz))) ASC
    LIMIT ${MAX_MATCHES}
  `);

  return rows.map(toJobDetail);
}

function toJobDetail(r: Row): JobDetail {
  const address = [r.address_line_1, r.city, r.state].filter((p) => p && p.trim()).join(", ");
  return {
    id: r.id,
    status: r.status,
    scheduledAt: new Date(r.scheduled_at),
    durationMin: r.estimated_duration_min != null ? Number(r.estimated_duration_min) : null,
    customerName: r.customer_name,
    customerPhone: r.customer_phone,
    serviceName: r.service_name,
    address: address || null,
    priceCents: r.quoted_amount_cents != null ? Number(r.quoted_amount_cents) : null,
    completedAt: r.completed_at ? new Date(r.completed_at) : null,
    quoteStatus: r.quote_status,
    invoice:
      r.invoice_id && r.invoice_number && r.invoice_status && r.invoice_token
        ? {
            id: r.invoice_id,
            number: r.invoice_number,
            status: r.invoice_status,
            totalCents: Number(r.invoice_total_cents ?? 0),
            token: r.invoice_token,
            sentAt: r.invoice_sent_at ? new Date(r.invoice_sent_at) : null,
            paidAt: r.invoice_paid_at ? new Date(r.invoice_paid_at) : null,
            tipCents: Number(r.invoice_tip_cents ?? 0),
            refundedCents: Number(r.invoice_refunded_cents ?? 0),
            refundedAt: r.invoice_refunded_at ? new Date(r.invoice_refunded_at) : null,
          }
        : null,
    reviewRequestedAt: r.review_requested_at ? new Date(r.review_requested_at) : null,
    reviewRating: r.review_rating != null ? Number(r.review_rating) : null,
    crewNames: r.crew_names ?? [],
  };
}
