// Village calendar wall-clock <-> real instant conversion.
//
// Village stores calendar job times (public.bookings.scheduled_at,
// public.job_days.starts_at) as WALL-CLOCK values in timestamptz columns: a
// 9:00 AM Eastern job is `2026-10-02T09:00:00Z`. The UTC digits are the clock
// face the provider booked, not a real instant. Treating that value as an
// instant puts every send time off by the provider's UTC offset (4 hours early
// in EDT: a 30-minute reminder for a 9:00 AM job lands at 4:30 AM).
//
// Rules:
// - Anything that compares a stored slot with `now`, schedules a send, or
//   writes a calendar (.ics) instant must go through `wallClockToInstant`.
// - Customer copy that prints the appointment time keeps reading the stored
//   UTC digits (`formatCustomerAppointment` / `formatBookingSlotLabel`).
//
// Pure module (no Prisma) so it can be unit-tested and imported anywhere.

/**
 * Fallback when a provider has no usable IANA zone. Matches the
 * `public.provider_profiles.timezone` column default in the village schema.
 */
export const WALL_CLOCK_FALLBACK_TIMEZONE = "America/New_York";

const HOUR_MS = 60 * 60 * 1000;

/** Return `timezone` when it is a valid IANA name, else the fallback zone. */
export function resolveWallClockTimezone(
  timezone: string | null | undefined,
): string {
  const tz = timezone?.trim();
  if (!tz) return WALL_CLOCK_FALLBACK_TIMEZONE;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz }).format(0);
    return tz;
  } catch {
    return WALL_CLOCK_FALLBACK_TIMEZONE;
  }
}

const formatterCache = new Map<string, Intl.DateTimeFormat>();

function zonedFormatter(timezone: string): Intl.DateTimeFormat {
  let formatter = formatterCache.get(timezone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat("en-US", {
      timeZone: timezone,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
    formatterCache.set(timezone, formatter);
  }
  return formatter;
}

/**
 * Offset (ms) to ADD to a real UTC instant to get the wall clock in
 * `timezone` (EDT is -4h, EST is -5h, PDT is -7h).
 */
export function timezoneOffsetMs(instantMs: number, timezone: string): number {
  const parts = zonedFormatter(timezone).formatToParts(new Date(instantMs));
  const get = (type: Intl.DateTimeFormatPartTypes): number =>
    Number.parseInt(parts.find((p) => p.type === type)?.value ?? "0", 10);
  const wallAsUtc = Date.UTC(
    get("year"),
    get("month") - 1,
    get("day"),
    get("hour") % 24,
    get("minute"),
    get("second"),
  );
  // Drop sub-second precision so the difference is a clean offset.
  const flooredInstant = Math.floor(instantMs / 1000) * 1000;
  return wallAsUtc - flooredInstant;
}

function toDate(value: Date | string): Date {
  return value instanceof Date ? value : new Date(value);
}

/**
 * Convert a stored wall-clock slot into the real instant in `timezone`.
 *
 * `2026-10-02T09:00:00Z` + America/New_York -> `2026-10-02T13:00:00Z`.
 *
 * DST behavior:
 * - Spring-forward gap (e.g. 2:30 AM that never happens): moves forward by the
 *   gap, so 2:30 AM becomes 3:30 AM daylight time.
 * - Fall-back overlap (1:30 AM happens twice): picks the first occurrence
 *   (daylight time), the earlier real instant.
 *
 * An invalid zone falls back to `WALL_CLOCK_FALLBACK_TIMEZONE`. An invalid date
 * returns an invalid Date.
 */
export function wallClockToInstant(
  stored: Date | string,
  timezone: string | null | undefined,
): Date {
  const wall = toDate(stored);
  const wallMs = wall.getTime();
  if (!Number.isFinite(wallMs)) return new Date(Number.NaN);
  const tz = resolveWallClockTimezone(timezone);

  // Offsets well before and after any transition near this wall time.
  const offsetBefore = timezoneOffsetMs(wallMs - 24 * HOUR_MS, tz);
  const offsetAfter = timezoneOffsetMs(wallMs + 24 * HOUR_MS, tz);
  const candidates = [wallMs - offsetBefore, wallMs - offsetAfter]
    .filter((t, i, all) => all.indexOf(t) === i)
    .filter((t) => t + timezoneOffsetMs(t, tz) === wallMs)
    .sort((a, b) => a - b);

  if (candidates.length > 0) return new Date(candidates[0]!);
  // Nonexistent wall time (spring-forward gap): use the pre-transition offset,
  // which lands the same distance past the jump.
  return new Date(wallMs - offsetBefore);
}

/**
 * Inverse of `wallClockToInstant`: express a real instant as a wall-clock value
 * in `timezone` (UTC digits = local clock face). Use it to build query windows
 * over stored slots, e.g. "bookings starting 23 to 25 hours from now".
 */
export function instantToWallClock(
  instant: Date | string,
  timezone: string | null | undefined,
): Date {
  const date = toDate(instant);
  const ms = date.getTime();
  if (!Number.isFinite(ms)) return new Date(Number.NaN);
  const tz = resolveWallClockTimezone(timezone);
  return new Date(ms + timezoneOffsetMs(ms, tz));
}

/** True when two stored wall-clock slots fall on the same calendar day. */
export function isSameWallClockDay(
  a: Date | string,
  b: Date | string,
): boolean {
  const da = toDate(a);
  const db = toDate(b);
  return (
    da.getUTCFullYear() === db.getUTCFullYear() &&
    da.getUTCMonth() === db.getUTCMonth() &&
    da.getUTCDate() === db.getUTCDate()
  );
}

const DAY_MS = 24 * HOUR_MS;

/** A provider-calendar day as a query window over stored wall-clock slots. */
export type WallClockDayWindow = {
  /** YYYY-MM-DD on the provider's calendar. */
  date: string;
  /** Inclusive start: the date's 00:00Z. */
  dayStart: Date;
  /** Exclusive end: the next date's 00:00Z. */
  dayEnd: Date;
};

/**
 * The provider's calendar date (YYYY-MM-DD) at the real instant `now`. A
 * 11:30 PM Friday text in California is still Friday.
 */
export function wallClockDateAt(
  now: Date | string,
  timezone: string | null | undefined,
): string {
  return instantToWallClock(now, timezone).toISOString().slice(0, 10);
}

/**
 * Window over stored slots for one calendar date: its 00:00Z to the next
 * 00:00Z. Slots are wall-clock UTC digits, so shifting this by the zone offset
 * (the old `startOfDayInTimezone` window) drops a 6am Pacific job onto the
 * previous day. Use the zone only to pick the date (`wallClockDateAt`).
 */
export function wallClockDayWindow(date: string): WallClockDayWindow {
  const dayStart = new Date(`${date}T00:00:00.000Z`);
  return { date, dayStart, dayEnd: new Date(dayStart.getTime() + DAY_MS) };
}

/** Today's window over stored slots, on the provider's calendar. */
export function wallClockTodayWindow(
  now: Date | string,
  timezone: string | null | undefined,
): WallClockDayWindow {
  return wallClockDayWindow(wallClockDateAt(now, timezone));
}
