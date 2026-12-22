/**
 * Shared payload builder for the C9 booking lifecycle events.
 *
 * Every emit site (job create, reschedule, cancel, storefront accept/decline,
 * and the per-day add/move/remove routes) needs the same shape, and a
 * multi-day job must carry EVERY JobDay; an invite built from
 * `booking.scheduledAt` alone silently drops days two onward, which is how a
 * five-day job showed up as a single Monday.
 */

import { prisma } from "@/records/lib/prisma";
import type { BookingEventAddress, BookingEventDay } from "@/records/inngest/client";
import { emitBookingRescheduled } from "@/records/lib/comms/booking-events";
import { bookingServiceName } from "@/records/lib/jobs/service-name";

export interface BookingEventBase {
  customerEmail: string | null;
  service: string;
  address: BookingEventAddress;
  scheduledAt: Date;
  durationMin: number;
  days: BookingEventDay[];
}

/**
 * Load the invite-shaped view of a booking, or null when it no longer exists.
 *
 * The customer email comes from the linked quote first (homeowners have no
 * account), then any linked customer profile; the service name prefers the
 * provider's own label and falls back to the category.
 */
export async function loadBookingEventBase(bookingId: string): Promise<BookingEventBase | null> {
  const b = await prisma.booking.findUnique({
    where: { id: bookingId },
    select: {
      scheduledAt: true,
      estimatedDurationMin: true,
      addressLine1: true,
      addressLine2: true,
      city: true,
      state: true,
      zip: true,
      customerEmail: true,
      customServiceName: true,
      providerService: { select: { name: true } },
      serviceOffering: {
        select: { serviceCategory: { select: { name: true } } },
      },
      quote: { select: { customerEmail: true } },
      customer: { select: { email: true } },
      customerProfile: { select: { user: { select: { email: true } } } },
    },
  });
  if (!b) return null;

  const durationMin = b.estimatedDurationMin ?? 60;
  const days = await loadBookingEventDays(bookingId, {
    startsAt: b.scheduledAt,
    durationMin,
  });

  return {
    customerEmail:
      b.customerEmail ??
      b.customer?.email ??
      b.quote?.customerEmail ??
      b.customerProfile?.user.email ??
      null,
    service: bookingServiceName(b),
    address: {
      line1: b.addressLine1,
      line2: b.addressLine2,
      city: b.city,
      state: b.state,
      zip: b.zip,
    },
    // Keep the top-level pair pointing at the first day so single-event
    // consumers stay correct even after days are added or removed.
    scheduledAt: days[0] ? new Date(days[0].startsAt) : b.scheduledAt,
    durationMin: days[0]?.durationMin ?? durationMin,
    days,
  };
}

/**
 * Re-issue the customer's calendar invite after the days of a job change.
 *
 * A day added, moved, or removed after the booking was created never reached
 * the customer before: `comms/booking.created` fires once, at create time,
 * with whatever days existed then. Emitting `rescheduled` lets the messaging side
 * SEQUENCE++ the same .ics UID with the full day list.
 *
 * Fire-and-forget by contract: `emitBookingRescheduled` swallows its own
 * errors so a comms hiccup can't fail the day write.
 */
export async function emitBookingDaysChanged(
  bookingId: string,
  providerProfileId: string,
  previousScheduledAt?: Date | null,
  options?: { skipProviderNotice?: boolean },
): Promise<void> {
  const base = await loadBookingEventBase(bookingId);
  if (!base) return;

  await emitBookingRescheduled({
    bookingId,
    providerProfileId,
    customerEmail: base.customerEmail,
    scheduledAt: base.scheduledAt.toISOString(),
    durationMin: base.durationMin,
    address: base.address,
    service: base.service,
    days: base.days,
    previousScheduledAt: (previousScheduledAt ?? base.scheduledAt).toISOString(),
    ...(options?.skipProviderNotice ? { skipProviderNotice: true } : {}),
  });
}

/**
 * Every JobDay of a booking, earliest first. Legacy bookings with no JobDay
 * rows fall back to a single synthetic day from the booking itself so the
 * payload shape never varies.
 */
export async function loadBookingEventDays(
  bookingId: string,
  fallback: { startsAt: Date; durationMin: number },
): Promise<BookingEventDay[]> {
  const rows = await prisma.jobDay.findMany({
    where: { bookingId },
    select: { id: true, startsAt: true, estimatedDurationMin: true },
    orderBy: [{ startsAt: "asc" }, { sortOrder: "asc" }],
  });
  if (rows.length === 0) {
    return [
      {
        jobDayId: null,
        startsAt: fallback.startsAt.toISOString(),
        durationMin: fallback.durationMin,
      },
    ];
  }
  return rows.map((r) => ({
    jobDayId: r.id,
    startsAt: r.startsAt.toISOString(),
    durationMin: r.estimatedDurationMin ?? fallback.durationMin,
  }));
}
