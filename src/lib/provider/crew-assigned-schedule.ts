import { Prisma } from "@prisma/client";

import { prisma } from "@/lib/prisma";
import { resolvePublicCrewMemberId, type BookingRow } from "@/lib/provider/provider-data";

type RawAssignedRow = {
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

function mapRows(rows: RawAssignedRow[]): BookingRow[] {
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

/**
 * JobDays assigned to this crew actor in [from, to). Grain is JobDay, not Booking.
 */
export async function getAssignedJobDaySchedule(input: {
  tenantId: string;
  actorId: string;
  from: Date;
  to: Date;
  excludeCompletedBookings?: boolean;
}): Promise<BookingRow[]> {
  const crewMemberId = await resolvePublicCrewMemberId(input.tenantId, input.actorId);
  if (!crewMemberId) return [];

  const fromStr = input.from.toISOString();
  const toStr = input.to.toISOString();
  const bookingFilter = input.excludeCompletedBookings
    ? Prisma.sql`AND b.status NOT IN ('cancelled', 'completed', 'paid_out')`
    : Prisma.sql`AND b.status NOT IN ('cancelled')`;

  const rows = await prisma.$queryRaw<RawAssignedRow[]>(Prisma.sql`
    SELECT
      jd.id,
      b.status,
      jd.starts_at AS scheduled_at,
      jd.estimated_duration_min,
      COALESCE(u.first_name, b.customer_name) AS customer_first_name,
      u.last_name AS customer_last_name,
      COALESCE(u.phone, b.customer_phone) AS customer_phone,
      b.address_line_1,
      b.city,
      b.state,
      b.zip,
      b.quoted_amount_cents,
      sc.name AS service_category_name
    FROM public.job_days jd
    JOIN public.bookings b ON b.id = jd.booking_id
    JOIN public.crew_dispatches d
      ON d.job_day_id = jd.id
     AND d.crew_member_id = ${crewMemberId}::uuid
     AND d.dispatch_status <> 'declined'
    LEFT JOIN public.customer_profiles cp ON cp.id = b.customer_profile_id
    LEFT JOIN public.users u ON u.id = cp.user_id
    LEFT JOIN public.service_offerings so ON so.id = b.service_offering_id
    LEFT JOIN public.service_categories sc ON sc.id = so.service_category_id
    WHERE jd.provider_profile_id = ${input.tenantId}::uuid
      AND jd.starts_at >= ${fromStr}::timestamptz
      AND jd.starts_at < ${toStr}::timestamptz
      ${bookingFilter}
    ORDER BY jd.starts_at ASC
    LIMIT 20
  `);

  return mapRows(rows);
}
