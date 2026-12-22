// Which upcoming jobs a thread's customer already has with this provider.
//
// A job booked in the dashboard leaves no calendar-invite facts on the thread,
// so "move it to Thursday" used to read as "no visit here" and the agent sent a
// brand-new invite, putting a duplicate job on the calendar. Both the
// reschedule fallback and send_calendar_invite's duplicate guard ask this
// module first.

import { Prisma } from "@prisma/client";

import type { BookingEventAddress } from "@/lib/calendar/booking-invite-dispatch";
import { loadGroupCustomerContacts } from "@/lib/group/group-customer-contact";
import { prisma } from "@/lib/prisma";
import { resolveBookingServiceLabel } from "@/lib/scheduling/booking-service-label";
import { formatCustomerAppointment } from "@/lib/scheduling/format-customer-appointment";

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/** Who the customer is. Any one identifier matching is enough. */
export type ThreadCustomerScope = {
  phones: string[];
  emails: string[];
  /** Word-boundary match on the booking / CRM / account name. */
  customerName?: string | null;
  bookingIds?: string[];
};

export type UpcomingCustomerBooking = {
  id: string;
  /** Stored wall-clock slot (UTC digits = provider clock face). */
  scheduledAt: Date;
  durationMinutes: number;
  serviceLabel: string;
  customerName: string | null;
  customerEmail: string | null;
  address: BookingEventAddress;
};

/**
 * The customer in a customer_group, read from the participants. Same scope
 * lookup_my_bookings uses, so "are we still on Thursday?" and "move it to
 * Friday" agree on which job is theirs.
 */
export async function groupCustomerScope(
  conversationId: string,
): Promise<ThreadCustomerScope> {
  const contacts = await loadGroupCustomerContacts(conversationId);
  return {
    phones: contacts.map((contact) => contact.phoneE164 ?? "").filter(Boolean),
    emails: contacts.map((contact) => contact.email ?? "").filter(Boolean),
  };
}

// Dashboard jobs store phones as typed ("(404) 555-0101"), agent jobs as
// E.164, so compare the last ten digits.
function phoneTails(phones: string[]): string[] {
  const tails = new Set<string>();
  for (const phone of phones) {
    const digits = phone.replace(/\D/g, "");
    if (digits.length >= 7) tails.add(digits.slice(-10));
  }
  return [...tails];
}

function scopeMatch(scope: ThreadCustomerScope): Prisma.Sql | null {
  const clauses: Prisma.Sql[] = [];

  const tails = phoneTails(scope.phones);
  if (tails.length > 0) {
    const list = Prisma.join(tails);
    clauses.push(Prisma.sql`(
      right(regexp_replace(coalesce(b.customer_phone, ''), '\\D', '', 'g'), 10) IN (${list})
      OR right(regexp_replace(coalesce(c.phone, ''), '\\D', '', 'g'), 10) IN (${list})
      OR right(regexp_replace(coalesce(u.phone, ''), '\\D', '', 'g'), 10) IN (${list})
    )`);
  }

  const emails = [
    ...new Set(scope.emails.map((email) => email.trim().toLowerCase()).filter(Boolean)),
  ];
  if (emails.length > 0) {
    const list = Prisma.join(emails);
    clauses.push(Prisma.sql`(
      lower(b.customer_email) IN (${list})
      OR lower(c.email) IN (${list})
      OR lower(u.email) IN (${list})
    )`);
  }

  // Whole-word match so "Al" does not pick up Alice's job.
  const name = scope.customerName?.trim().toLowerCase().replace(/\s+/g, " ");
  if (name && name.length >= 2) {
    const needle = `% ${name.replace(/[\\%_]/g, (ch) => `\\${ch}`)} %`;
    clauses.push(Prisma.sql`(
      (' ' || lower(coalesce(b.customer_name, '')) || ' ') LIKE ${needle}
      OR (' ' || lower(coalesce(c.name, '')) || ' ') LIKE ${needle}
      OR (' ' || lower(coalesce(u.first_name, '') || ' ' || coalesce(u.last_name, '')) || ' ') LIKE ${needle}
    )`);
  }

  const ids = (scope.bookingIds ?? []).filter((id) => UUID_RE.test(id));
  if (ids.length > 0) {
    clauses.push(
      Prisma.sql`b.id IN (${Prisma.join(ids.map((id) => Prisma.sql`${id}::uuid`))})`,
    );
  }

  if (clauses.length === 0) return null;
  return Prisma.join(clauses, " OR ");
}

/**
 * Open jobs for this customer starting at or after `nowWallClock` (a stored
 * wall-clock value, see instantToWallClock), soonest first.
 */
export async function findUpcomingCustomerBookings(
  tenantId: string,
  scope: ThreadCustomerScope,
  nowWallClock: Date,
): Promise<UpcomingCustomerBooking[]> {
  const match = scopeMatch(scope);
  if (!match) return [];

  const rows = await prisma.$queryRaw<
    Array<{
      id: string;
      scheduled_at: Date;
      estimated_duration_min: number | null;
      custom_service_name: string | null;
      provider_service_name: string | null;
      service_category_name: string | null;
      customer_name: string | null;
      customer_email: string | null;
      address_line_1: string;
      address_line_2: string | null;
      city: string;
      state: string;
      zip: string;
    }>
  >(Prisma.sql`
    SELECT
      b.id,
      b.scheduled_at,
      b.estimated_duration_min,
      b.custom_service_name,
      ps.name AS provider_service_name,
      sc.name AS service_category_name,
      COALESCE(NULLIF(btrim(b.customer_name), ''), c.name,
        NULLIF(btrim(coalesce(u.first_name, '') || ' ' || coalesce(u.last_name, '')), '')) AS customer_name,
      COALESCE(b.customer_email, c.email, u.email) AS customer_email,
      b.address_line_1, b.address_line_2, b.city, b.state, b.zip
    FROM public.bookings b
    LEFT JOIN public.customer_profiles cp ON cp.id = b.customer_profile_id
    LEFT JOIN public.users u ON u.id = cp.user_id
    LEFT JOIN public.customers c ON c.id = b.customer_id
    LEFT JOIN public.provider_services ps ON ps.id = b.provider_service_id
    LEFT JOIN public.service_offerings so ON so.id = b.service_offering_id
    LEFT JOIN public.service_categories sc ON sc.id = so.service_category_id
    WHERE b.provider_profile_id = ${tenantId}::uuid
      AND b.status::text IN ('quote', 'requested', 'accepted', 'confirmed')
      AND b.scheduled_at >= ${nowWallClock.toISOString()}::timestamptz
      AND (${match})
    ORDER BY b.scheduled_at ASC
    LIMIT 10
  `);

  return rows.map((row) => ({
    id: row.id,
    scheduledAt: new Date(row.scheduled_at),
    durationMinutes: row.estimated_duration_min ?? 60,
    serviceLabel:
      resolveBookingServiceLabel({
        customServiceName: row.custom_service_name,
        providerServiceName: row.provider_service_name,
        categoryName: row.service_category_name,
      }) ?? "Visit",
    customerName: row.customer_name?.trim() || null,
    customerEmail: row.customer_email?.trim() || null,
    address: {
      line1: row.address_line_1,
      line2: row.address_line_2,
      city: row.city,
      state: row.state,
      zip: row.zip,
    },
  }));
}

/** "Lawn mowing, Tue, Nov 25 at 9am ET" for listing a visit to the model. */
export function describeUpcomingBooking(
  booking: UpcomingCustomerBooking,
  timezone: string,
): string {
  return `${booking.serviceLabel}, ${formatCustomerAppointment(booking.scheduledAt, { timezone })}`;
}
