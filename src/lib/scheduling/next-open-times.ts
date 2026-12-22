// The next few open appointment times on a provider's calendar, phrased for a
// first text to a new customer ("Thursday at 9 AM"). Used by the instant quote
// text-back, which offers times before the customer has named a day.

import * as providerData from "@/lib/provider/provider-data";
import type { AvailabilitySlot, BookingRow } from "@/lib/provider/provider-data";
import { findOpenSlotsOnDay } from "@/lib/scheduling/find-open-slots";
import { getProviderTimezone } from "@/lib/scheduling/timezone";
import { wallClockDayWindow } from "@/lib/scheduling/wall-clock";

export type NextOpenTime = {
  startIso: string;
  /** "tomorrow at 9 AM", "Thursday at 1:30 PM". */
  label: string;
};

/**
 * Six days ahead keeps every weekday name unambiguous: day 1..6 never repeats
 * today's weekday, so "Thursday" can only mean one date.
 */
export const NEXT_OPEN_TIMES_HORIZON_DAYS = 6;

// Stored bookings are wall-clock digits; half a day of margin each side keeps
// a late job from the night before (and its buffer) in range. Mirrors
// check_scheduling_availability.
const RANGE_MARGIN_MS = 12 * 60 * 60 * 1000;

/** YYYY-MM-DD of `now` in `timezone`, then `offset` calendar days later. */
function localDatePlusDays(now: Date, timezone: string, offset: number): string {
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: timezone }).format(now);
  const [y, m, d] = today.split("-").map(Number);
  return new Date(Date.UTC(y!, m! - 1, d! + offset)).toISOString().slice(0, 10);
}

function formatTime(startIso: string, timezone: string): string {
  return new Intl.DateTimeFormat("en-US", {
    timeZone: timezone,
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
  })
    .format(new Date(startIso))
    .replace(":00", "");
}

function formatWeekday(startIso: string, timezone: string): string {
  return new Intl.DateTimeFormat("en-US", { timeZone: timezone, weekday: "long" }).format(
    new Date(startIso),
  );
}

/**
 * Pure picker: the first open slot on each of the next open days, starting
 * tomorrow (a same-day offer to a stranger reads pushy and is often already
 * past by the time they reply). At most one time per day so the customer gets
 * a real choice of days.
 */
export function pickNextOpenTimes(opts: {
  now: Date;
  timezone: string;
  availability: AvailabilitySlot[];
  bookings: BookingRow[];
  durationMinutes?: number;
  count?: number;
  horizonDays?: number;
}): NextOpenTime[] {
  const count = opts.count ?? 2;
  const horizon = opts.horizonDays ?? NEXT_OPEN_TIMES_HORIZON_DAYS;
  const duration = opts.durationMinutes ?? 60;
  const picked: NextOpenTime[] = [];

  for (let offset = 1; offset <= horizon && picked.length < count; offset++) {
    const dateIso = localDatePlusDays(opts.now, opts.timezone, offset);
    const [first] = findOpenSlotsOnDay(
      dateIso,
      opts.availability,
      opts.bookings,
      opts.timezone,
      duration,
      1,
    );
    if (!first) continue;
    const day = offset === 1 ? "tomorrow" : formatWeekday(first.startIso, opts.timezone);
    picked.push({
      startIso: first.startIso,
      label: `${day} at ${formatTime(first.startIso, opts.timezone)}`,
    });
  }

  return picked;
}

/** Load the provider's hours and bookings, then pick the next open times. */
export async function findNextOpenTimes(
  tenantId: string,
  opts: { now?: Date; count?: number; durationMinutes?: number; state?: string | null } = {},
): Promise<NextOpenTime[]> {
  const now = opts.now ?? new Date();
  const timezone = await getProviderTimezone(tenantId, opts.state ?? null);
  const firstDay = localDatePlusDays(now, timezone, 1);
  const lastDay = localDatePlusDays(now, timezone, NEXT_OPEN_TIMES_HORIZON_DAYS);
  const rangeStart = new Date(wallClockDayWindow(firstDay).dayStart.getTime() - RANGE_MARGIN_MS);
  const rangeEnd = new Date(wallClockDayWindow(lastDay).dayEnd.getTime() + RANGE_MARGIN_MS);

  const [availability, bookings] = await Promise.all([
    providerData.getRecurringAvailability(tenantId),
    providerData.getBookingsInRange(tenantId, rangeStart, rangeEnd),
  ]);

  return pickNextOpenTimes({
    now,
    timezone,
    availability,
    bookings,
    count: opts.count,
    durationMinutes: opts.durationMinutes,
  });
}
