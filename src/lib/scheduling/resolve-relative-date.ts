// Deterministic relative date resolution against an anchor clock in a timezone.
// Week boundaries use Sunday–Saturday to match public.availability day_of_week (0=Sunday).

import { formatDateInTimezone, getZonedParts } from "@/lib/scheduling/timezone";

export type RelativeDateResult =
  | { ok: true; dateIso: string }
  | { ok: false; ambiguous: string[] };

const DAY_NAMES: Record<string, number> = {
  sunday: 0,
  sun: 0,
  monday: 1,
  mon: 1,
  tuesday: 2,
  tue: 2,
  tues: 2,
  wednesday: 3,
  wed: 3,
  thursday: 4,
  thu: 4,
  thur: 4,
  thurs: 4,
  friday: 5,
  fri: 5,
  saturday: 6,
  sat: 6,
};

function dateKey(year: number, month: number, day: number): string {
  return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

function addDays(year: number, month: number, day: number, delta: number): string {
  const d = new Date(Date.UTC(year, month - 1, day + delta, 12, 0, 0));
  return dateKey(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate());
}

function sundayOfWeek(year: number, month: number, day: number, dow: number): string {
  return addDays(year, month, day, -dow);
}

function parseDayName(text: string): number | null {
  const key = text.trim().toLowerCase();
  return DAY_NAMES[key] ?? null;
}

function normalizePhrase(phrase: string): string {
  return phrase.trim().toLowerCase().replace(/\s+/g, " ");
}

/**
 * Resolve common relative date phrases against an anchor instant.
 * Returns YYYY-MM-DD in the anchor timezone, or two concrete options when ambiguous.
 */
export function resolveRelativeDate(
  phrase: string,
  anchor: Date,
  timezone: string,
): RelativeDateResult {
  const normalized = normalizePhrase(phrase);
  const parts = getZonedParts(anchor, timezone);
  const anchorKey = dateKey(parts.year, parts.month, parts.day);

  if (normalized === "today") {
    return { ok: true, dateIso: anchorKey };
  }

  if (normalized === "tomorrow") {
    return { ok: true, dateIso: addDays(parts.year, parts.month, parts.day, 1) };
  }

  const thisWeekMatch = normalized.match(/^this(?:\s+week)?\s+(sun|mon|tue|wed|thu|fri|sat|sunday|monday|tuesday|wednesday|thursday|friday|saturday)\w*$/);
  if (thisWeekMatch) {
    const targetDow = parseDayName(thisWeekMatch[1]!);
    if (targetDow === null) {
      return { ok: false, ambiguous: [anchorKey] };
    }
    const weekSun = sundayOfWeek(parts.year, parts.month, parts.day, parts.dayOfWeek);
    const [sy, sm, sd] = weekSun.split("-").map(Number);
    const target = addDays(sy!, sm!, sd!, targetDow);
    return { ok: true, dateIso: target };
  }

  const nextWeekMatch = normalized.match(/^next(?:\s+week)?\s+(sun|mon|tue|wed|thu|fri|sat|sunday|monday|tuesday|wednesday|thursday|friday|saturday)\w*$/);
  if (nextWeekMatch) {
    const targetDow = parseDayName(nextWeekMatch[1]!);
    if (targetDow === null) {
      return { ok: false, ambiguous: [anchorKey] };
    }
    const weekSun = sundayOfWeek(parts.year, parts.month, parts.day, parts.dayOfWeek);
    const [sy, sm, sd] = weekSun.split("-").map(Number);
    const nextWeekSun = addDays(sy!, sm!, sd!, 7);
    const [ny, nm, nd] = nextWeekSun.split("-").map(Number);
    const target = addDays(ny!, nm!, nd!, targetDow);
    return { ok: true, dateIso: target };
  }

  const bareDayMatch = normalized.match(/^(sun|mon|tue|wed|thu|fri|sat|sunday|monday|tuesday|wednesday|thursday|friday|saturday)\w*$/);
  if (bareDayMatch) {
    const targetDow = parseDayName(bareDayMatch[1]!);
    if (targetDow === null) {
      return { ok: false, ambiguous: [anchorKey] };
    }

    let delta = targetDow - parts.dayOfWeek;
    if (delta < 0) delta += 7;
    if (delta === 0) {
      // Same weekday as today: still today (caller applies time-of-day separately).
      return { ok: true, dateIso: anchorKey };
    }
    return { ok: true, dateIso: addDays(parts.year, parts.month, parts.day, delta) };
  }

  // "this Thursday" shorthand without "week"
  const thisDayMatch = normalized.match(/^this\s+(sun|mon|tue|wed|thu|fri|sat|sunday|monday|tuesday|wednesday|thursday|friday|saturday)\w*$/);
  if (thisDayMatch) {
    return resolveRelativeDate(`this week ${thisDayMatch[1]}`, anchor, timezone);
  }

  const nextDayMatch = normalized.match(/^next\s+(sun|mon|tue|wed|thu|fri|sat|sunday|monday|tuesday|wednesday|thursday|friday|saturday)\w*$/);
  if (nextDayMatch) {
    return resolveRelativeDate(`next week ${nextDayMatch[1]}`, anchor, timezone);
  }

  return { ok: false, ambiguous: [anchorKey] };
}

export type WeekDaysResult = { ok: true; days: string[] } | { ok: false };

/**
 * Resolve bare week phrases ("next week", "this week") to concrete days.
 * "this week" only returns today and later so we never offer past days.
 */
export function resolveWeekDays(
  phrase: string,
  anchor: Date,
  timezone: string,
): WeekDaysResult {
  const normalized = normalizePhrase(phrase);
  const match = normalized.match(/^(this|next)\s+week$/);
  if (!match) return { ok: false };

  const parts = getZonedParts(anchor, timezone);
  const weekSun = sundayOfWeek(parts.year, parts.month, parts.day, parts.dayOfWeek);
  const [sy, sm, sd] = weekSun.split("-").map(Number);
  const offset = match[1] === "next" ? 7 : 0;

  const days: string[] = [];
  for (let i = 0; i < 7; i++) {
    days.push(addDays(sy!, sm!, sd!, offset + i));
  }

  if (match[1] === "this") {
    const todayKey = dateKey(parts.year, parts.month, parts.day);
    return { ok: true, days: days.filter((d) => d >= todayKey) };
  }

  return { ok: true, days };
}

/** Format two concrete dates for a clarifying question. */
export function formatAmbiguousOptions(
  anchor: Date,
  timezone: string,
  optionA: string,
  optionB: string,
): string {
  const fmt = (iso: string) => {
    const d = new Date(`${iso}T12:00:00`);
    const weekday = new Intl.DateTimeFormat("en-US", {
      timeZone: timezone,
      weekday: "short",
    }).format(d);
    const [, m, day] = iso.split("-");
    return `${weekday} ${m}/${day}`;
  };
  return `Do you mean ${fmt(optionA)} or ${fmt(optionB)}?`;
}

/** Reject startIso values far in the past/future or with a suspicious year. */
export function validateStartIso(
  startIso: string,
  anchor: Date,
  timezone: string,
): { ok: true } | { ok: false; message: string } {
  const parsed = new Date(startIso);
  if (Number.isNaN(parsed.getTime())) {
    return { ok: false, message: "I need a valid startIso datetime (ISO 8601 with timezone)." };
  }

  const anchorYear = getZonedParts(anchor, timezone).year;
  const eventYear = getZonedParts(parsed, timezone).year;

  if (eventYear < anchorYear) {
    return {
      ok: false,
      message: `That date looks like ${eventYear}. Did you mean ${anchorYear}?`,
    };
  }

  const oneYearMs = 365 * 24 * 60 * 60 * 1000;
  const twoYearsMs = 2 * oneYearMs;
  if (parsed.getTime() < anchor.getTime() - oneYearMs) {
    return { ok: false, message: "That start time is more than a year in the past." };
  }
  if (parsed.getTime() > anchor.getTime() + twoYearsMs) {
    return { ok: false, message: "That start time is too far in the future." };
  }

  return { ok: true };
}

export { formatDateInTimezone };
