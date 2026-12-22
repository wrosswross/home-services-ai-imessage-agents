// When the weekly route proposal shows, and when a moved customer is told.
//
// Calendar slots are stored as wall-clock digits in UTC columns (see
// src/lib/calendar/wall-clock.ts), so every date here is a wall-clock face:
// `face.getUTCDay()` is the weekday the owner sees. Only `noticeAt` is a real
// instant, because the send gateway compares it with the clock.

import { providerInstantToWallClock, wallClockToProviderInstant } from "@/records/lib/calendar/wall-clock";

/** Sunday from 5 PM the card shows next week; it stays up through Monday. */
export const PROPOSAL_OPENS_HOUR = 17;
/** The day-ahead text goes at 5 PM the day before, or earlier for early quiet hours. */
export const NOTICE_HOUR = 17;
/** The send gateway's default quiet hours start (the messaging side quiet-hours.ts). */
export const DEFAULT_QUIET_START_MIN = 21 * 60;
/**
 * Moves stop this long before the owner's quiet hours begin on the evening
 * before the earlier day. Later than that, quiet hours would hold the text
 * until the morning of the visit, which is too late to be a day-ahead text.
 */
export const NOTICE_MARGIN_MIN = 45;

export const WEEKDAY_NAMES = [
  "Sunday",
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
] as const;

export function dateKey(face: Date): string {
  return face.toISOString().slice(0, 10);
}

export function faceOfDate(key: string, minutes = 0): Date {
  const d = new Date(`${key}T00:00:00.000Z`);
  d.setUTCMinutes(minutes);
  return d;
}

export function addDays(key: string, days: number): string {
  const d = faceOfDate(key);
  d.setUTCDate(d.getUTCDate() + days);
  return dateKey(d);
}

export function weekdayOf(key: string): number {
  return faceOfDate(key).getUTCDay();
}

/** Monday-first index (Monday 0 to Sunday 6). */
export const mondayIndex = (weekday: number) => (weekday + 6) % 7;

/**
 * The Monday whose week the card proposes right now, or null outside the
 * window (Sunday 5 PM through the end of Monday, provider time).
 */
export function proposalWeekStart(now: Date, timeZone: string | null | undefined): string | null {
  const face = providerInstantToWallClock(now, timeZone);
  const today = dateKey(face);
  const weekday = face.getUTCDay();
  if (weekday === 0 && face.getUTCHours() >= PROPOSAL_OPENS_HOUR) return addDays(today, 1);
  if (weekday === 1) return today;
  return null;
}

/** Can a visit still move between these dates and be told a day ahead? */
export function canNoticeMove(
  fromDate: string,
  toDate: string,
  now: Date,
  timeZone: string | null | undefined,
  quietStartMin: number = DEFAULT_QUIET_START_MIN,
): boolean {
  const earlier = fromDate < toDate ? fromDate : toDate;
  const lastNotice = faceOfDate(addDays(earlier, -1), quietStartMin - NOTICE_MARGIN_MIN);
  return providerInstantToWallClock(now, timeZone).getTime() <= lastNotice.getTime();
}

/** "21:00" to minutes after midnight; the gateway's default when unset or unreadable. */
export function parseQuietStart(value: string | null | undefined): number {
  const m = /^(\d{1,2}):(\d{2})/.exec(value?.trim() ?? "");
  if (!m) return DEFAULT_QUIET_START_MIN;
  const minutes = Number(m[1]) * 60 + Number(m[2]);
  // A quiet start in the small hours (after midnight) leaves the evening open.
  if (minutes < 12 * 60) return 24 * 60;
  return Math.min(minutes, 24 * 60);
}

/**
 * When the day-ahead text is due: the day before the earlier day, at 5 PM or
 * 45 minutes before the owner's quiet hours start, whichever is earlier; now
 * if that has passed.
 */
export function noticeAtFor(
  fromDate: string,
  toDate: string,
  now: Date,
  timeZone: string | null | undefined,
  quietStartMin: number = DEFAULT_QUIET_START_MIN,
): Date {
  const earlier = fromDate < toDate ? fromDate : toDate;
  const minutes = Math.min(NOTICE_HOUR * 60, quietStartMin - NOTICE_MARGIN_MIN);
  const due = wallClockToProviderInstant(faceOfDate(addDays(earlier, -1), minutes), timeZone);
  return due.getTime() > now.getTime() ? due : now;
}

/** Tomorrow's date for the provider: the first day a move may land on outside a proposal. */
export function tomorrowKey(now: Date, timeZone: string | null | undefined): string {
  return addDays(dateKey(providerInstantToWallClock(now, timeZone)), 1);
}

/** Whole wall-clock days from one stored slot to another. */
export function daysBetween(from: Date, to: Date): number {
  const day = (d: Date) => Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
  return Math.round((day(to) - day(from)) / (24 * 60 * 60_000));
}
