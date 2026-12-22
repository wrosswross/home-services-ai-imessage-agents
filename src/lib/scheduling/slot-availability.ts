// Pure slot checker: working hours, booking overlap, and buffer gaps.

import type { AvailabilitySlot, BookingRow } from "@/lib/provider/provider-data";
import { getZonedParts } from "@/lib/scheduling/timezone";
import { wallClockToInstant } from "@/lib/scheduling/wall-clock";

export type SlotCheckResult =
  | { status: "ok" }
  | { status: "outside_hours"; reason: string }
  | { status: "conflict"; reason: string };

type ProposedSlot = {
  startIso: string;
  durationMinutes: number;
};

function parseHHMM(hhmm: string): number {
  const [h, m] = hhmm.split(":").map(Number);
  return (h ?? 0) * 60 + (m ?? 0);
}

function formatTimeLabel(date: Date, timezone: string): string {
  return new Intl.DateTimeFormat("en-US", {
    timeZone: timezone,
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
  }).format(date);
}

function customerLabel(booking: BookingRow): string {
  const name = [booking.customerFirstName, booking.customerLastName]
    .filter(Boolean)
    .join(" ");
  return name || "another job";
}

/**
 * A booking's real start and end. Stored slots are wall-clock digits (see
 * wall-clock.ts), while proposed slots are real instants, so the booking has
 * to be converted before the two can be compared.
 */
function bookingSpan(booking: BookingRow, timezone: string): { start: Date; end: Date } {
  const start = wallClockToInstant(booking.scheduledAt, timezone);
  const duration = booking.estimatedDurationMin ?? 60;
  return { start, end: new Date(start.getTime() + duration * 60_000) };
}

/**
 * Check whether a proposed slot fits inside working hours and avoids conflicts.
 * Availability times are treated as local wall-clock hours in `timezone`.
 * `proposed.startIso` is a real instant; bookings are stored wall-clock slots.
 * When multiple windows exist on the same day, buffer_minutes uses the max value.
 */
export function checkSlotAvailability(
  proposed: ProposedSlot,
  availability: AvailabilitySlot[],
  bookings: BookingRow[],
  timezone: string,
  excludeBookingId?: string,
): SlotCheckResult {
  const start = new Date(proposed.startIso);
  const end = new Date(start.getTime() + proposed.durationMinutes * 60_000);

  if (Number.isNaN(start.getTime())) {
    return { status: "outside_hours", reason: "Invalid start time." };
  }

  const startParts = getZonedParts(start, timezone);
  const endParts = getZonedParts(end, timezone);

  const dayWindows = availability.filter(
    (w) => w.isActive && w.dayOfWeek === startParts.dayOfWeek,
  );

  if (dayWindows.length === 0) {
    return {
      status: "outside_hours",
      reason: "That day has no working hours on file.",
    };
  }

  const startMinutes = startParts.hour * 60 + startParts.minute;
  const endMinutes =
    endParts.hour * 60 + endParts.minute +
    (endParts.day !== startParts.day ? 24 * 60 : 0);

  const insideWindow = dayWindows.some((w) => {
    const wStart = parseHHMM(w.startTime);
    const wEnd = parseHHMM(w.endTime);
    return startMinutes >= wStart && endMinutes <= wEnd;
  });

  if (!insideWindow) {
    const windowDesc = dayWindows
      .map((w) => `${w.startTime}–${w.endTime}`)
      .join(", ");
    return {
      status: "outside_hours",
      reason: `Requested ${formatTimeLabel(start, timezone)}–${formatTimeLabel(end, timezone)} is outside working hours (${windowDesc}).`,
    };
  }

  // Per-day buffer: max across windows (multiple windows same day).
  const bufferMinutes = Math.max(
    15,
    ...dayWindows.map((w) => w.bufferMinutes ?? 15),
  );

  const activeBookings = bookings.filter(
    (b) => b.id !== excludeBookingId && !["cancelled", "completed", "paid_out"].includes(b.status),
  );

  for (const booking of activeBookings) {
    const { start: bStart, end: bEnd } = bookingSpan(booking, timezone);
    const bufferedStart = new Date(bStart.getTime() - bufferMinutes * 60_000);
    const bufferedEnd = new Date(bEnd.getTime() + bufferMinutes * 60_000);

    const overlaps =
      start.getTime() < bufferedEnd.getTime() && end.getTime() > bufferedStart.getTime();

    if (overlaps) {
      const directOverlap =
        start.getTime() < bEnd.getTime() && end.getTime() > bStart.getTime();

      if (directOverlap) {
        return {
          status: "conflict",
          reason: `${formatTimeLabel(start, timezone)}–${formatTimeLabel(end, timezone)} overlaps ${customerLabel(booking)} ${formatTimeLabel(bStart, timezone)}–${formatTimeLabel(bEnd, timezone)}.`,
        };
      }

      return {
        status: "conflict",
        reason: `Needs ${bufferMinutes} min buffer around ${customerLabel(booking)} (${formatTimeLabel(bStart, timezone)}–${formatTimeLabel(bEnd, timezone)}).`,
      };
    }
  }

  return { status: "ok" };
}
