/**
 * Fixture setup for src/eval/scenarios/customer-facing.ts.
 *
 * Every write here is scoped to the eval tenant's seeded rows (ids starting
 * eeeeeeee-e0a1). Nothing touches a real provider.
 */

import { Prisma } from "@prisma/client";

import { prisma } from "@/lib/prisma";

import {
  AI_ACTOR_ID,
  ATL_SHINE_TENANT_ID,
  CUSTOMER_GROUP_CONV_ID,
  KAREN_ACCEPTED_BOOKING_ID,
  KAREN_ACTOR_ID,
} from "./ids";

/** A second upcoming job for Karen, for "which one do you mean?" scenarios. */
export const KAREN_SECOND_BOOKING_ID = "eeeeeeee-e0a1-b000-0001-0000000000c2";

/** Seeded SMS numbers (scripts/seed-eval.ts). */
export const KAREN_PHONE = "+14045550199";
export const DAVID_PHONE = "+14045550196";

/** Undo anything a previous customer-facing journey left on the shared fixtures. */
export async function resetCustomerFacingFixtures(): Promise<void> {
  await prisma.$executeRaw(Prisma.sql`
    UPDATE public.bookings
    SET custom_service_name = NULL, updated_at = now()
    WHERE id = ${KAREN_ACCEPTED_BOOKING_ID}::uuid
  `);
  await prisma.$executeRaw(Prisma.sql`
    UPDATE public.bookings
    SET status = 'cancelled'::public."BookingStatus",
        cancelled_at = COALESCE(cancelled_at, now()),
        updated_at = now()
    WHERE id = ${KAREN_SECOND_BOOKING_ID}::uuid
  `);
}

/**
 * Make the customer group an existing thread, not a first contact: the booked
 * text and Karen's "Ok." from two days ago, as in the production threads these
 * evals come from. Without it Village opens with its introduction and the turn
 * takes a different path. The runner wipes these rows before the next journey.
 */
export async function seedExistingGroupThread(): Promise<void> {
  const rows: Array<{ direction: "outbound" | "inbound"; actorId: string; body: string; minutesAgo: number }> = [
    {
      direction: "outbound",
      actorId: AI_ACTOR_ID,
      body: "Hi Karen, your job with ATL Shine Exterior Cleaning is booked for Thursday. Reply here if anything changes.",
      minutesAgo: 2 * 24 * 60,
    },
    { direction: "inbound", actorId: KAREN_ACTOR_ID, body: "Ok.", minutesAgo: 2 * 24 * 60 - 1 },
  ];
  for (const row of rows) {
    await prisma.$executeRaw(Prisma.sql`
      INSERT INTO comms.messages (id, conversation_id, channel, direction, author_actor_id, status, body, created_at)
      VALUES (
        gen_random_uuid(),
        ${CUSTOMER_GROUP_CONV_ID}::uuid,
        'sms'::comms."ConversationChannel",
        ${row.direction}::comms."MessageDirection",
        ${row.actorId}::uuid,
        ${row.direction === "inbound" ? "received" : "delivered"}::comms."MessageStatus",
        ${row.body},
        now() - (${row.minutesAgo}::int * interval '1 minute')
      )
    `);
  }
}

/** Standard setup for a customer-group journey: clean fixtures, existing thread. */
export async function existingCustomerThread(): Promise<void> {
  await resetCustomerFacingFixtures();
  await seedExistingGroupThread();
}

/**
 * Give Karen's booking an owner-typed service name, the way the dashboard
 * stores a custom job. The linked category stays as seeded, so any text that
 * prints the category instead of this name is the bug.
 */
export async function setKarenCustomServiceName(name: string): Promise<void> {
  await prisma.$executeRaw(Prisma.sql`
    UPDATE public.bookings
    SET custom_service_name = ${name}, updated_at = now()
    WHERE id = ${KAREN_ACCEPTED_BOOKING_ID}::uuid
  `);
}

/** Put a second active job on Karen's calendar, five days after the first. */
export async function addSecondKarenBooking(): Promise<void> {
  await prisma.$executeRaw(Prisma.sql`
    INSERT INTO public.bookings
      (id, provider_profile_id, customer_profile_id, service_offering_id, status,
       scheduled_at, address_line_1, city, state, zip,
       latitude, longitude, quoted_amount_cents, updated_at)
    SELECT
      ${KAREN_SECOND_BOOKING_ID}::uuid, provider_profile_id, customer_profile_id,
      service_offering_id, 'accepted'::public."BookingStatus",
      scheduled_at + interval '5 days', address_line_1, city, state, zip,
      latitude, longitude, quoted_amount_cents, now()
    FROM public.bookings
    WHERE id = ${KAREN_ACCEPTED_BOOKING_ID}::uuid
    ON CONFLICT (id) DO UPDATE
      SET status = 'accepted'::public."BookingStatus",
          scheduled_at = EXCLUDED.scheduled_at,
          cancelled_at = NULL,
          cancelled_by = NULL,
          updated_at = now()
  `);
}

/**
 * The customer text a dashboard reschedule sends (booking-reschedule-notify).
 * Under EVAL_MODE the send is stubbed and the message row is still written to
 * whichever thread the router picks, which is what the routing eval checks.
 */
export async function sendDashboardMoveNotice(
  bookingId: string,
  phoneE164: string,
): Promise<void> {
  const { notifyCustomerBooking } = await import("@/lib/delivery/notify-customer-booking");
  await notifyCustomerBooking({
    tenantId: ATL_SHINE_TENANT_ID,
    phoneE164,
    body: "Your job has been moved to Friday at 2:00 PM. An updated calendar invite was also sent if we have your email.",
    idempotencyKey: `eval-reschedule-customer-sms:${bookingId}:${Date.now()}`,
    kind: "booking_updated",
    bookingId,
  });
}

/** Tomorrow at `hour`:00 on the provider's clock, in the stored wall-clock form (UTC digits = local time). */
export function tomorrowWallClockIso(hour: number, timezone = "America/New_York"): string {
  const date = new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date(Date.now() + 24 * 60 * 60 * 1000));
  return `${date}T${String(hour).padStart(2, "0")}:00:00.000Z`;
}
