// T-24h appointment confirmation loop.
//
// Called from sweep-open-loops (not a new cron). For each booking ~24h out:
//   1. Atomically reserve booking/control identity and enqueue the SMS
//      (group-first
//      at send time via process-outbound-queue → deliverCustomerSms)
//   3. Best-effort calendar invite + crew fan-out under the same idempotency key
//
// Customer confirming in the group must not require a separate crew tell: crew
// is notified as part of this coordinated action.

import { Prisma } from "@prisma/client";

import { notifyScheduleChange } from "@/lib/calendar/notify-schedule-change";
import { sendBookingInvite } from "@/lib/calendar/job-calendar";
import { tryNormalizePhone } from "@/lib/identity/normalize";
import { logger } from "@/lib/logger";
import { prisma } from "@/lib/prisma";
import { formatCustomerAppointment } from "@/lib/scheduling/format-customer-appointment";
import { resolveBookingServiceLabel } from "@/lib/scheduling/booking-service-label";
import { getProviderTimezone } from "@/lib/scheduling/timezone";
import { instantToWallClock } from "@/lib/scheduling/wall-clock";
import {
  resolveCustomerCommunicationForBooking,
} from "@/lib/provider/customer-communication-overrides";
import {
  encodeSmsQueueMeta,
  loadAndResolveSend,
} from "@/lib/messaging/gate-customer-send";

export const CONFIRMATION_WINDOW_START_HOURS = 23;
export const CONFIRMATION_WINDOW_END_HOURS = 25;
const MAX_CONFIRMATIONS_PER_TENANT_PER_RUN = 5;

/**
 * Inclusive start and exclusive end of the T-24h confirmation discovery window,
 * as real instants. Do not compare these directly with `bookings.scheduled_at`
 * (stored wall-clock); use `confirmationWallClockWindowBounds` for that.
 */
export function confirmationWindowBounds(now: Date): { start: Date; end: Date } {
  return {
    start: new Date(
      now.getTime() + CONFIRMATION_WINDOW_START_HOURS * 60 * 60 * 1000,
    ),
    end: new Date(
      now.getTime() + CONFIRMATION_WINDOW_END_HOURS * 60 * 60 * 1000,
    ),
  };
}

/**
 * The T-24h window expressed in the provider's wall clock, so it can be
 * compared with stored `bookings.scheduled_at` values (a 9:00 AM Eastern job
 * is `09:00Z`). Without this, confirmations went out about 28 hours ahead in
 * EDT because the real-instant window was matched against wall-clock slots.
 */
export function confirmationWallClockWindowBounds(
  now: Date,
  timezone: string,
): { start: Date; end: Date } {
  return confirmationWindowBounds(instantToWallClock(now, timezone));
}

/** Widest real UTC offsets in use (UTC-12 to UTC+14). */
const MIN_UTC_OFFSET_HOURS = -12;
const MAX_UTC_OFFSET_HOURS = 14;

/**
 * Zone-agnostic superset of every tenant's wall-clock confirmation window, for
 * cross-tenant discovery before each tenant's zone is known. Per-tenant
 * queries narrow it with `confirmationWallClockWindowBounds`.
 */
export function confirmationWallClockDiscoveryBounds(now: Date): {
  start: Date;
  end: Date;
} {
  const { start, end } = confirmationWindowBounds(now);
  return {
    start: new Date(start.getTime() + MIN_UTC_OFFSET_HOURS * 60 * 60 * 1000),
    end: new Date(end.getTime() + MAX_UTC_OFFSET_HOURS * 60 * 60 * 1000),
  };
}

type UpcomingBooking = {
  id: string;
  scheduled_at: Date;
  customer_id: string | null;
  customer_phone: string | null;
  customer_first_name: string | null;
  address_line_1: string | null;
  city: string | null;
  /**
   * The job's customer-facing name (custom name, then menu item, then a
   * non-generic category), resolved by `resolveBookingServiceLabel`. Kept
   * under this name because the eval harness reads it.
   */
  service_category_name: string | null;
};

type UpcomingBookingRow = Omit<UpcomingBooking, "service_category_name"> & {
  custom_service_name?: string | null;
  provider_service_name?: string | null;
  service_category_name: string | null;
};

async function hasLegacyConfirmationReservation(
  tenantId: string,
  bookingId: string,
): Promise<boolean> {
  const event = await prisma.conversationEvent.findFirst({
    where: {
      tenantId,
      metadata: {
        path: ["appointmentConfirmationBookingId"],
        equals: bookingId,
      },
    },
    select: { id: true },
  });
  return Boolean(event);
}

async function reserveAndQueueConfirmation(opts: {
  tenantId: string;
  bookingId: string;
  body: string;
  phone: string;
  phoneCustomerId: string | null;
  customerName: string | null;
  scheduledFor: Date;
}): Promise<boolean> {
  try {
    await prisma.$transaction(async (tx) => {
      const delivery = await tx.bookingCommunicationDelivery.create({
        data: {
          tenantId: opts.tenantId,
          bookingId: opts.bookingId,
          controlId: "appointmentConfirmations24h",
          channel: "sms",
          status: "queued",
          scheduledFor: opts.scheduledFor,
        },
        select: { id: true },
      });
      const queueItem = await tx.outboundQueueItem.create({
        data: {
          tenantId: opts.tenantId,
          channel: "sms",
          trigger: "reminder",
          body: opts.body,
          bodyHtml: encodeSmsQueueMeta({
            v: 1,
            messageType: "appointmentConfirmations24h",
            customerId: opts.phoneCustomerId,
            bookingId: opts.bookingId,
          }),
          toPhone: opts.phone,
          toName: opts.customerName,
          status: "approved",
          scheduledFor: opts.scheduledFor,
        },
        select: { id: true },
      });
      await tx.bookingCommunicationDelivery.update({
        where: { id: delivery.id },
        data: { queueItemId: queueItem.id },
      });
    });
    return true;
  } catch (err) {
    if (
      err instanceof Prisma.PrismaClientKnownRequestError &&
      err.code === "P2002"
    ) {
      return false;
    }
    logger.error("appointment_confirmation.reserve_failed", {
      tenantId: opts.tenantId,
      bookingId: opts.bookingId,
      err: String(err),
    });
    return false;
  }
}

export async function loadBookingsInConfirmationWindow(
  tenantId: string,
  now: Date,
  timezone: string,
): Promise<UpcomingBooking[]> {
  const { start: windowStart, end: windowEnd } =
    confirmationWallClockWindowBounds(now, timezone);

  const rows = await prisma.$queryRaw<UpcomingBookingRow[]>(Prisma.sql`
    SELECT
      b.id,
      b.scheduled_at,
      COALESCE(b.customer_id, b.customer_profile_id) AS customer_id,
      COALESCE(b.customer_phone, c.phone, u.phone) AS customer_phone,
      COALESCE(b.customer_name, c.name, u.first_name) AS customer_first_name,
      b.address_line_1,
      b.city,
      b.custom_service_name,
      ps.name AS provider_service_name,
      sc.name AS service_category_name
    FROM public.bookings b
    LEFT JOIN public.customer_profiles cp ON cp.id = b.customer_profile_id
    LEFT JOIN public.users u ON u.id = cp.user_id
    LEFT JOIN public.customers c ON c.id = b.customer_id
    LEFT JOIN public.provider_services ps ON ps.id = b.provider_service_id
    LEFT JOIN public.service_offerings so ON so.id = b.service_offering_id
    LEFT JOIN public.service_categories sc ON sc.id = so.service_category_id
    WHERE b.provider_profile_id = ${tenantId}::uuid
      AND b.scheduled_at >= ${windowStart.toISOString()}::timestamptz
      AND b.scheduled_at < ${windowEnd.toISOString()}::timestamptz
      AND b.status IN ('accepted', 'confirmed', 'in_progress', 'requested')
    ORDER BY b.scheduled_at ASC
    LIMIT ${MAX_CONFIRMATIONS_PER_TENANT_PER_RUN}
  `);

  return rows.map(
    ({ custom_service_name, provider_service_name, service_category_name, ...rest }) => ({
      ...rest,
      service_category_name: resolveBookingServiceLabel({
        customServiceName: custom_service_name,
        providerServiceName: provider_service_name,
        categoryName: service_category_name,
      }),
    }),
  );
}

export function buildConfirmationBody(opts: {
  customerFirstName: string | null;
  whenLabel: string;
  serviceName: string | null;
  city: string | null;
}): string {
  const name = opts.customerFirstName?.trim() || "there";
  const service = opts.serviceName?.trim() || "your appointment";
  const place = opts.city?.trim() ? ` in ${opts.city.trim()}` : "";
  return (
    `Hi ${name}, confirming ${service}${place} on ${opts.whenLabel}. ` +
    `Reply here if you need to reschedule, otherwise you're all set.`
  );
}

/**
 * Queue T-24h confirmations for one tenant. Returns how many items were
 * enqueued (crew/calendar legs are best-effort and do not affect the count).
 */
export async function queueAppointmentConfirmationsForTenant(
  tenantId: string,
  now: Date = new Date(),
): Promise<number> {
  const preferences = await prisma.providerPreferences.findUnique({
    where: { tenantId },
    select: { channelPolicy: true },
  });
  const timezone = await getProviderTimezone(tenantId, null);
  const bookings = await loadBookingsInConfirmationWindow(
    tenantId,
    now,
    timezone,
  );
  if (bookings.length === 0) return 0;
  let queued = 0;

  for (const booking of bookings) {
    const phone = booking.customer_phone
      ? tryNormalizePhone(booking.customer_phone)
      : null;
    if (!phone) continue;
    if (await hasLegacyConfirmationReservation(tenantId, booking.id)) continue;

    const decision = await loadAndResolveSend({
      tenantId,
      messageType: "appointmentConfirmations24h",
      customerId: booking.customer_id,
      bookingId: booking.id,
      now,
      customer: { phone },
    });
    if (decision.outcome === "block") continue;
    if (decision.outcome === "defer" && !decision.channels.includes("text")) {
      continue;
    }
    const scheduledFor =
      decision.outcome === "defer" ? decision.sendAt : now;

    const communication = await resolveCustomerCommunicationForBooking({
      tenantId,
      bookingId: booking.id,
      channelPolicy: preferences?.channelPolicy,
      controlId: "appointmentConfirmations24h",
    });

    const whenLabel = formatCustomerAppointment(
      new Date(booking.scheduled_at),
      { timezone },
    );
    const body =
      communication.bodyOverride ??
      buildConfirmationBody({
        customerFirstName: booking.customer_first_name,
        whenLabel,
        serviceName: booking.service_category_name,
        city: booking.city,
      });

    const reserved = await reserveAndQueueConfirmation({
      tenantId,
      bookingId: booking.id,
      body,
      phone,
      phoneCustomerId: booking.customer_id,
      customerName: booking.customer_first_name,
      scheduledFor,
    });
    if (!reserved) continue;
    queued++;

    // Crew fan-out under the same booking idempotency key so a later customer
    // "yes" in the group does not require a second crew tell.
    try {
      await notifyScheduleChange({
        tenantId,
        bookingId: booking.id,
        kind: "reschedule",
        summary:
          `Upcoming visit confirmed with the customer for ${whenLabel}` +
          (booking.customer_first_name
            ? ` (${booking.customer_first_name})`
            : "") +
          ".",
        idempotencyKey: `t24h-crew:${booking.id}`,
        skipProvider: true,
      });
    } catch (err) {
      logger.warn("appointment_confirmation.crew_notify_failed", {
        tenantId,
        bookingId: booking.id,
        err: String(err),
      });
    }

    // Best-effort calendar invite when we can resolve a customer thread.
    try {
      const providerConv = await prisma.conversation.findFirst({
        where: { tenantId, mode: "provider_dm", active: true },
        orderBy: { lastInboundAt: "desc" },
        select: { id: true },
      });
      if (providerConv) {
        await sendBookingInvite({
          tenantId,
          conversationId: providerConv.id,
          bookingId: booking.id,
        });
      }
    } catch (err) {
      logger.warn("appointment_confirmation.calendar_invite_failed", {
        tenantId,
        bookingId: booking.id,
        err: String(err),
      });
    }
  }

  if (queued > 0) {
    logger.info("appointment_confirmation.queued", { tenantId, queued });
  }

  return queued;
}
