// Read-only booking lookup for linked homeowners ("Are we still on Thursday?").

import { createTool } from "@inngest/agent-kit";
import { Prisma } from "@prisma/client";
import { z } from "zod";

import { requireCtx } from "@/lib/context";
import { prisma } from "@/lib/prisma";
import {
  loadCollectedFacts,
  parseCalendarFacts,
  parseCalendarInvitesByCustomer,
} from "@/lib/calendar/calendar-facts";
import { loadGroupCustomerContacts } from "@/lib/group/group-customer-contact";
import { formatBookingLocationLine } from "@/lib/delivery/booking-location";
import { resolveBookingServiceLabel } from "@/lib/scheduling/booking-service-label";
import { formatCustomerAppointment } from "@/lib/scheduling/format-customer-appointment";
import { getProviderTimezone } from "@/lib/scheduling/timezone";
import { resolveCustomerThreadProvider } from "@/lib/tools/homeowner/provider-link";
import type { Ctx } from "@/lib/resolver";

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/**
 * Whose bookings "my bookings" means. In a group the answer is the customer in
 * the room, not the sender: when the provider asks "are we still on?", matching
 * on their own number returns an empty book and reads as "nothing is scheduled".
 */
async function resolveBookingIdentities(
  ctx: Ctx,
): Promise<{ phones: string[]; emails: string[] }> {
  if (ctx.mode === "customer_group") {
    const contacts = await loadGroupCustomerContacts(ctx.conversationId);
    if (contacts.length > 0) {
      return {
        phones: dedupe(contacts.map((contact) => contact.phoneE164)),
        emails: dedupe(contacts.map((contact) => contact.email)).map((email) =>
          email.toLowerCase(),
        ),
      };
    }
  }

  const actor = await prisma.actor.findUnique({
    where: { id: ctx.actorId },
    select: { phoneE164: true, email: true },
  });
  return {
    phones: dedupe([actor?.phoneE164]),
    emails: dedupe([actor?.email]).map((email) => email.toLowerCase()),
  };
}

function dedupe(values: Array<string | null | undefined>): string[] {
  const seen = new Set<string>();
  for (const value of values) {
    const trimmed = value?.trim();
    if (trimmed) seen.add(trimmed);
  }
  return [...seen];
}

/** Bookings this conversation already put on the calendar. */
async function bookingIdsFromConversationFacts(
  conversationId: string,
): Promise<string[]> {
  const facts = await loadCollectedFacts(conversationId);
  const ids = [
    typeof facts.booking_id === "string" ? facts.booking_id : null,
    parseCalendarFacts(facts)?.bookingId ?? null,
    ...Object.values(parseCalendarInvitesByCustomer(facts)).map(
      (invite) => invite.bookingId ?? null,
    ),
  ];
  return dedupe(ids).filter((id) => UUID_RE.test(id));
}

function matchAnyPhone(phones: string[]): Prisma.Sql {
  if (phones.length === 0) return Prisma.sql`false`;
  const list = Prisma.join(phones);
  return Prisma.sql`(b.customer_phone IN (${list}) OR u.phone IN (${list}))`;
}

function matchAnyEmail(emails: string[]): Prisma.Sql {
  if (emails.length === 0) return Prisma.sql`false`;
  const list = Prisma.join(emails);
  return Prisma.sql`(lower(b.customer_email) IN (${list}) OR lower(u.email) IN (${list}))`;
}

function matchAnyBookingId(bookingIds: string[]): Prisma.Sql {
  if (bookingIds.length === 0) return Prisma.sql`false`;
  return Prisma.sql`b.id IN (${Prisma.join(
    bookingIds.map((id) => Prisma.sql`${id}::uuid`),
  )})`;
}

export const lookupMyBookings = createTool({
  name: "lookup_my_bookings",
  description:
    "Look up this customer's next visit with this business. Call when they ask if they are still on the schedule, what time to expect the crew, or whether a booked day is still on. Returns only this customer's jobs. Never other customers. Read-only.",
  parameters: z.object({
    days: z
      .number()
      .int()
      .min(1)
      .max(30)
      .default(14)
      .describe("How many days ahead to search (1-30, default 14)"),
  }),
  handler: async ({ days }, _opts): Promise<string> => {
    const ctx = requireCtx();
    const providerProfileId = await resolveCustomerThreadProvider(ctx);
    if (!providerProfileId) {
      return (
        "I am not linked to a specific provider on this thread yet, so I cannot " +
        "look up your appointments. Share which business you booked with and I " +
        "can help from there."
      );
    }

    const { phones, emails } = await resolveBookingIdentities(ctx);
    // Bookings this thread created are ours by construction, even when the
    // customer record carries no phone or email to match on.
    const factBookingIds = await bookingIdsFromConversationFacts(ctx.conversationId);

    if (phones.length === 0 && emails.length === 0 && factBookingIds.length === 0) {
      return (
        "I do not have a phone or email on file for you yet, so I cannot match " +
        "your bookings. Share the phone number you used when you booked."
      );
    }

    const clampedDays =
      typeof days === "number" && !Number.isNaN(days) ? days : 14;
    const now = new Date();
    const windowEnd = new Date(now.getTime() + clampedDays * 24 * 60 * 60 * 1000);

    const rows = await prisma.$queryRaw<
      Array<{
        id: string;
        status: string;
        scheduled_at: Date;
        address_line_1: string | null;
        city: string | null;
        state: string | null;
        zip: string | null;
        custom_service_name: string | null;
        provider_service_name: string | null;
        service_category_name: string | null;
      }>
    >(Prisma.sql`
      SELECT
        b.id,
        b.status::text AS status,
        b.scheduled_at,
        b.address_line_1,
        b.city,
        b.state,
        b.zip,
        b.custom_service_name,
        ps.name AS provider_service_name,
        sc.name AS service_category_name
      FROM public.bookings b
      LEFT JOIN public.customer_profiles cp ON cp.id = b.customer_profile_id
      LEFT JOIN public.users u ON u.id = cp.user_id
      LEFT JOIN public.provider_services ps ON ps.id = b.provider_service_id
      LEFT JOIN public.service_offerings so ON so.id = b.service_offering_id
      LEFT JOIN public.service_categories sc ON sc.id = so.service_category_id
      WHERE b.provider_profile_id = ${providerProfileId}::uuid
        AND b.scheduled_at >= ${now.toISOString()}::timestamptz
        AND b.scheduled_at <= ${windowEnd.toISOString()}::timestamptz
        AND b.status NOT IN ('cancelled', 'completed', 'paid_out')
        AND (
          ${matchAnyPhone(phones)}
          OR ${matchAnyEmail(emails)}
          OR ${matchAnyBookingId(factBookingIds)}
        )
      ORDER BY b.scheduled_at ASC
      LIMIT 10
    `);

    if (rows.length === 0) {
      return `I do not see any upcoming appointments for you in the next ${clampedDays} days.`;
    }

    const timezone = await getProviderTimezone(providerProfileId, null);
    const lines = rows.map((b) => {
      const when = formatCustomerAppointment(new Date(b.scheduled_at), {
        timezone,
      });
      // The owner's name for the job, never the bare category ("Other").
      const service =
        resolveBookingServiceLabel({
          customServiceName: b.custom_service_name,
          providerServiceName: b.provider_service_name,
          categoryName: b.service_category_name,
        }) ?? "Service visit";
      const place = formatBookingLocationLine({
        addressLine1: b.address_line_1,
        city: b.city,
        state: b.state,
        zip: b.zip,
      });
      const statusNote =
        b.status === "requested" ? " (awaiting provider confirmation)" : "";
      return place
        ? `- ${when}: ${service} at ${place}${statusNote}`
        : `- ${when}: ${service}${statusNote}`;
    });

    return `Yes, here is what I have on the schedule:\n${lines.join("\n")}`;
  },
});
