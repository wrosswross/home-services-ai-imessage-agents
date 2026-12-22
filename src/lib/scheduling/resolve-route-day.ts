// Resolve which single calendar day a route request means, on the provider's
// own calendar, and the query window for it.
//
// "Today" is the provider's local date (their IANA zone), so a 10pm text in
// California still means that California day. The window, though, is built
// from the date's UTC digits: Village stores job slots as wall-clock values
// (a 7am job is `07:00Z`, see wall-clock.ts), so the local day is simply that
// date's 00:00Z to the next 00:00Z. Shifting the window by the zone offset
// would drop a 6am Pacific job onto the previous day's route. The window
// itself comes from `wallClockDayWindow`, shared with the today schedule.

import { resolveRelativeDate } from "@/lib/scheduling/resolve-relative-date";
import { formatDateInTimezone } from "@/lib/scheduling/timezone";
import { wallClockDayWindow } from "@/lib/scheduling/wall-clock";

/** Far enough to plan the next two months of routes. */
export const ROUTE_MAX_DAYS_AHEAD = 60;
/** Far enough back to look over a quarter of driving (mileage, a disputed visit). */
export const ROUTE_MAX_DAYS_BACK = 90;

const DAY_MS = 24 * 60 * 60 * 1000;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

export type RouteDayWhen = "past" | "today" | "future";

export type RouteDay = {
  /** YYYY-MM-DD on the provider's calendar. */
  date: string;
  when: RouteDayWhen;
  /** "today", "tomorrow (Sat Oct 24)", "Mon Oct 26". */
  label: string;
  /** Wall-clock window [dayStart, dayEnd) over stored job slots. */
  dayStart: Date;
  dayEnd: Date;
};

export type RouteDayResult =
  | { ok: true; day: RouteDay }
  | { ok: false; message: string };

const utcMidnight = (date: string): number => Date.parse(`${date}T00:00:00.000Z`);

/** Rejects shapes like 2026-02-30 that Date would silently roll forward. */
function isRealDate(date: string): boolean {
  const ms = utcMidnight(date);
  return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === date;
}

/** "Mon Oct 26", plus the year when it is not the provider's current year. */
export function formatRouteDayLabel(date: string, todayDate: string): string {
  const d = new Date(utcMidnight(date) + 12 * 60 * 60 * 1000);
  const weekday = d.toLocaleDateString("en-US", { weekday: "short", timeZone: "UTC" });
  const month = d.toLocaleDateString("en-US", { month: "short", timeZone: "UTC" });
  const year = date.slice(0, 4) === todayDate.slice(0, 4) ? "" : ` ${date.slice(0, 4)}`;
  return `${weekday} ${month} ${d.getUTCDate()}${year}`;
}

/**
 * Turn get_route input into one provider-calendar day. `date` (YYYY-MM-DD)
 * wins; otherwise `day` may be today, tomorrow, or a weekday ("monday",
 * "next monday"), resolved in `timezone`. A bare weekday is the next one on
 * or after today, so "Monday" on a Monday is today.
 */
export function resolveRouteDay(
  input: { day?: string | null; date?: string | null },
  now: Date,
  timezone: string,
): RouteDayResult {
  const today = formatDateInTimezone(now, timezone);
  const rawDate = input.date?.trim() || null;
  const rawDay = input.day?.trim() || null;

  let date: string;
  // Models sometimes put the ISO date in `day`; treat it as the date.
  const explicit = rawDate ?? (rawDay && ISO_DATE.test(rawDay) ? rawDay : null);
  if (explicit) {
    if (!ISO_DATE.test(explicit) || !isRealDate(explicit)) {
      return {
        ok: false,
        message: `"${explicit}" is not a date I can read. Pass date as YYYY-MM-DD (today is ${today}).`,
      };
    }
    date = explicit;
  } else {
    const phrase = rawDay ?? "today";
    const resolved = resolveRelativeDate(phrase, now, timezone);
    if (!resolved.ok) {
      return {
        ok: false,
        message: `Could not tell which day "${phrase}" means. Pass date as YYYY-MM-DD (today is ${today}).`,
      };
    }
    date = resolved.dateIso;
  }

  const offsetDays = Math.round((utcMidnight(date) - utcMidnight(today)) / DAY_MS);
  const shortLabel = formatRouteDayLabel(date, today);

  if (offsetDays > ROUTE_MAX_DAYS_AHEAD || offsetDays < -ROUTE_MAX_DAYS_BACK) {
    return {
      ok: false,
      message:
        `Routes cover up to ${ROUTE_MAX_DAYS_AHEAD} days ahead and ${ROUTE_MAX_DAYS_BACK} days back. ` +
        `${shortLabel} is outside that, so ask for a closer day.`,
    };
  }

  const label =
    offsetDays === 0
      ? "today"
      : offsetDays === 1
        ? `tomorrow (${shortLabel})`
        : offsetDays === -1
          ? `yesterday (${shortLabel})`
          : shortLabel;

  const { dayStart, dayEnd } = wallClockDayWindow(date);
  return {
    ok: true,
    day: {
      date,
      when: offsetDays === 0 ? "today" : offsetDays > 0 ? "future" : "past",
      label,
      dayStart,
      dayEnd,
    },
  };
}
