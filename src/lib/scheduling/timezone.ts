// Provider timezone resolution for scheduling. Prefers quiet_hours_timezone from
// comms.provider_preferences; falls back to a US state default, then America/New_York.

import { prisma } from "@/lib/prisma";

const STATE_TIMEZONE: Record<string, string> = {
  GA: "America/New_York",
  FL: "America/New_York",
  NY: "America/New_York",
  CA: "America/Los_Angeles",
  TX: "America/Chicago",
  CO: "America/Denver",
};

const DEFAULT_TIMEZONE = "America/New_York";

/** Resolve IANA timezone for a provider tenant. */
export async function getProviderTimezone(
  tenantId: string,
  state?: string | null,
): Promise<string> {
  const prefs = await prisma.providerPreferences.findUnique({
    where: { tenantId },
    select: { quietHoursTimezone: true },
  });

  if (prefs?.quietHoursTimezone) {
    return prefs.quietHoursTimezone;
  }

  if (state) {
    const normalized = state.trim().toUpperCase();
    if (STATE_TIMEZONE[normalized]) {
      return STATE_TIMEZONE[normalized];
    }
  }

  return DEFAULT_TIMEZONE;
}

export function defaultTimezoneForState(state?: string | null): string {
  if (!state) return DEFAULT_TIMEZONE;
  return STATE_TIMEZONE[state.trim().toUpperCase()] ?? DEFAULT_TIMEZONE;
}

type ZonedParts = {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
  dayOfWeek: number;
};

const WEEKDAY_TO_DOW: Record<string, number> = {
  Sun: 0,
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6,
};

/** Calendar date/time parts in an IANA timezone (dayOfWeek: 0=Sunday). */
export function getZonedParts(date: Date, timezone: string): ZonedParts {
  const formatter = new Intl.DateTimeFormat("en-US", {
    timeZone: timezone,
    year: "numeric",
    month: "numeric",
    day: "numeric",
    hour: "numeric",
    minute: "numeric",
    second: "numeric",
    weekday: "short",
    hour12: false,
  });

  const parts = formatter.formatToParts(date);
  const get = (type: Intl.DateTimeFormatPartTypes): number => {
    const raw = parts.find((p) => p.type === type)?.value ?? "0";
    return Number.parseInt(raw, 10);
  };

  const weekdayShort = parts.find((p) => p.type === "weekday")?.value ?? "Sun";

  return {
    year: get("year"),
    month: get("month"),
    day: get("day"),
    hour: get("hour") % 24,
    minute: get("minute"),
    second: get("second"),
    dayOfWeek: WEEKDAY_TO_DOW[weekdayShort] ?? 0,
  };
}

/** Format YYYY-MM-DD in the given timezone. */
export function formatDateInTimezone(date: Date, timezone: string): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(date);
}

/**
 * Offset (ms) to ADD to a UTC instant to get the wall-clock time in `timezone`
 * at that instant, i.e. `wallClockUtcMs = date.getTime() + offset`. Positive
 * east of UTC, negative west (e.g. America/New_York ≈ -14_400_000 in EDT).
 */
function getTimezoneOffsetMs(date: Date, timezone: string): number {
  const dtf = new Intl.DateTimeFormat("en-US", {
    timeZone: timezone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
  const parts = dtf.formatToParts(date);
  const get = (type: Intl.DateTimeFormatPartTypes): number => {
    const raw = parts.find((p) => p.type === type)?.value ?? "0";
    return Number.parseInt(raw, 10);
  };
  // formatToParts gives the wall-clock in `timezone` as if it were UTC;
  // comparing that against the real UTC instant yields the zone's offset.
  const asUtc = Date.UTC(
    get("year"),
    get("month") - 1,
    get("day"),
    get("hour") % 24,
    get("minute"),
    get("second"),
  );
  return asUtc - date.getTime();
}

/**
 * Start of the local calendar day (midnight) containing `date` in `timezone`,
 * returned as the equivalent UTC instant. This is the timezone-aware
 * replacement for `setUTCHours(0, 0, 0, 0)`; the latter silently computes
 * the UTC day, not the provider's actual calendar day, which drops jobs
 * scheduled late in the day for providers west of UTC (see CONTEXT below).
 *
 * CONTEXT: a job rescheduled to "today at 9pm" for a New York provider is
 * ~01:00 UTC tomorrow. A naive UTC day window excludes it from "today" even
 * though it is unambiguously today on the provider's own calendar/clock.
 *
 * Only for columns that hold real instants (sent_at, created_at). Stored job
 * slots (bookings.scheduled_at, job_days.starts_at) are wall-clock digits, so
 * a "today's jobs" window must come from `wallClockTodayWindow` in
 * wall-clock.ts instead; this shifted window drops a 6am Pacific job.
 */
export function startOfDayInTimezone(date: Date, timezone: string): Date {
  const parts = getZonedParts(date, timezone);
  // Local midnight, first guessed as if it were already a UTC instant, then
  // corrected by that same instant's real UTC offset (single correction is
  // sufficient outside the ~1hr/year DST-transition instant at midnight).
  const naiveUtcMidnightMs = Date.UTC(parts.year, parts.month - 1, parts.day, 0, 0, 0, 0);
  const offsetMs = getTimezoneOffsetMs(new Date(naiveUtcMidnightMs), timezone);
  return new Date(naiveUtcMidnightMs - offsetMs);
}

/**
 * Exclusive end of the local calendar day containing `date` in `timezone`
 * (i.e. the start of the next local day), as a UTC instant. Pair with
 * `startOfDayInTimezone` for a `[start, end)` "today" window.
 */
export function endOfDayInTimezone(date: Date, timezone: string): Date {
  const start = startOfDayInTimezone(date, timezone);
  return new Date(start.getTime() + 24 * 60 * 60 * 1000);
}

function formatHourMinute(hour: number, minute: number): string {
  let h = hour;
  const ampm = h >= 12 ? "pm" : "am";
  if (h > 12) h -= 12;
  if (h === 0) h = 12;
  const mm = minute === 0 ? "" : `:${String(minute).padStart(2, "0")}`;
  return `${h}${mm}${ampm}`;
}

/**
 * Format a short time like "9am" / "2:30pm" in an IANA timezone.
 * Use this for real instants (now, send-at). Not for stored booking slots.
 */
export function formatInProviderTz(date: Date, timezone: string): string {
  const parts = getZonedParts(date, timezone);
  return formatHourMinute(parts.hour, parts.minute);
}

const COMPACT_US_ZONE: Record<string, string> = {
  "America/New_York": "ET",
  "America/Chicago": "CT",
  "America/Denver": "MT",
  "America/Los_Angeles": "PT",
  "America/Phoenix": "MST",
  "America/Anchorage": "AKT",
  "Pacific/Honolulu": "HST",
};

/**
 * Compact zone tag for customer copy: ET / CT / MT / PT, or Intl short name.
 * Shared by wall-clock slot labels and true-instant appointment labels.
 */
export function compactZoneAbbreviation(timezone: string, date: Date): string | null {
  const compact = COMPACT_US_ZONE[timezone];
  if (compact) return compact;
  try {
    const probe = new Date(
      Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate(), 12),
    );
    const name = new Intl.DateTimeFormat("en-US", {
      timeZone: timezone,
      timeZoneName: "short",
    })
      .formatToParts(probe)
      .find((part) => part.type === "timeZoneName")?.value;
    return name ?? null;
  } catch {
    return null;
  }
}

/**
 * Format a Village booking slot.
 *
 * `scheduledAt` is stored as wall-clock UTC: a 2:30pm calendar job is
 * `14:30Z`. Passing that through America/New_York turns it into 10:30am
 * (Tobin / Sandra Turley, 2026-09-05). Read the UTC clock instead.
 * The same 2:30 label is correct in California; we only append PT vs ET.
 */
export function formatBookingWallClock(date: Date): string {
  return formatHourMinute(date.getUTCHours(), date.getUTCMinutes());
}

/** Calendar slot plus the provider's zone: "2:30pm ET" / CT / MT / PT. */
export function formatBookingSlotLabel(date: Date, timezone: string): string {
  const time = formatBookingWallClock(date);
  const compact = compactZoneAbbreviation(timezone, date);
  return compact ? `${time} ${compact}` : time;
}

/** Human-readable clock line for agent system prompts. */
export function formatSchedulingClock(date: Date, timezone: string): string {
  const weekday = new Intl.DateTimeFormat("en-US", {
    timeZone: timezone,
    weekday: "long",
  }).format(date);
  const datePart = formatDateInTimezone(date, timezone);
  const timePart = new Intl.DateTimeFormat("en-US", {
    timeZone: timezone,
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
  }).format(date);

  return `${weekday}, ${datePart} ${timePart} (${timezone})`;
}

export function buildSchedulingClockBlock(date: Date, timezone: string): string {
  const clock = formatSchedulingClock(date, timezone);
  return [
    "## Clock (authoritative for scheduling)",
    `Right now: ${clock}`,
    'When the user says "this Thursday", "next week", etc., resolve against this clock.',
    "If unclear, ask one clarifying question with two concrete dates. Never invent a year.",
  ].join("\n");
}
