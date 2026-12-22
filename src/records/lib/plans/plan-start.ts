import { addCalendarDays } from "@/records/lib/calendar/date-keys";
import { prisma } from "@/records/lib/prisma";
import { toLatLng } from "@/records/lib/route-proposals/geo";
import { loadStreetWeekday } from "@/records/lib/route-proposals/load-street-day";
import { getZonedParts, resolveProviderTimeZone } from "@/records/lib/service-agreements/timezone";

import { dateKeyWeekday, isDateKey, monthInSeason, type PlanCadenceSpec } from "./plan-offer";

/**
 * "Start on the day we're on your street" (sign-up step 2). There are no
 * route-area settings: the day is the weekday of the business's plan visits
 * nearest the address, read with the weekly route's own
 * loadStreetWeekday(), so the door, the sign-up page and the
 * route never disagree.
 */

/** The latest first visit a customer can pick. */
export const PLAN_START_MAX_DAYS = 400;

export type PlanStartWindow = {
  /** The suggested first visit, YYYY-MM-DD. */
  dateKey: string;
  /** The street's weekday (0 Sunday), or null when no plan visit is near. */
  streetWeekday: number | null;
  /** Earliest and latest days the customer may pick instead. */
  minDateKey: string;
  maxDateKey: string;
  /** Weekdays (0 Sunday) the business works; empty when it has no hours set. */
  workingWeekdays: number[];
};

/** Today in the provider's zone, as YYYY-MM-DD. */
export function providerTodayKey(now: Date, timeZone: string): string {
  const p = getZonedParts(now, timeZone);
  return `${p.year}-${String(p.month).padStart(2, "0")}-${String(p.day).padStart(2, "0")}`;
}

/**
 * Pure: the first in-season day from tomorrow on, moved forward to the
 * street's weekday when there is one. With no street day yet, it moves to the
 * next day the business works (its weekly hours), so a plan never defaults to
 * a closed day such as Sunday.
 */
export function suggestPlanStart(input: {
  todayKey: string;
  season: Pick<PlanCadenceSpec, "seasonStartMonth" | "seasonEndMonth">;
  streetWeekday: number | null;
  /** Weekdays (0 Sunday) with active weekly hours. Empty or absent: any day. */
  workingWeekdays?: readonly number[] | null;
}): PlanStartWindow {
  const minDateKey = addCalendarDays(input.todayKey, 1);
  const maxDateKey = addCalendarDays(input.todayKey, PLAN_START_MAX_DAYS);
  let key = minDateKey;
  // Off season: jump to the first of the next season month (at most a year out).
  for (let i = 0; i < 370 && !monthInSeason(Number(key.slice(5, 7)), input.season); i += 1) {
    key = addCalendarDays(key, 1);
  }
  if (input.streetWeekday != null) {
    let aligned = key;
    for (let i = 0; i < 7 && dateKeyWeekday(aligned) !== input.streetWeekday; i += 1) {
      aligned = addCalendarDays(aligned, 1);
    }
    // A season that ends before the street's day comes round keeps the in-season day.
    if (monthInSeason(Number(aligned.slice(5, 7)), input.season)) key = aligned;
  } else if (input.workingWeekdays && input.workingWeekdays.length > 0) {
    const working = new Set(input.workingWeekdays);
    let aligned = key;
    for (let i = 0; i < 7 && !working.has(dateKeyWeekday(aligned)); i += 1) {
      aligned = addCalendarDays(aligned, 1);
    }
    if (monthInSeason(Number(aligned.slice(5, 7)), input.season)) key = aligned;
  }
  // The suggestion must be a day the start calendar offers: in season and on a
  // working day or the street's day. Moving to the street day can run past the
  // season's end and leave a closed day (a Sunday), so walk on to an open one.
  const working = input.workingWeekdays ?? [];
  if (working.length > 0) {
    const open = (k: string) =>
      monthInSeason(Number(k.slice(5, 7)), input.season) &&
      (working.includes(dateKeyWeekday(k)) || dateKeyWeekday(k) === input.streetWeekday);
    for (let i = 0; i < 370 && !open(key) && key < maxDateKey; i += 1) {
      key = addCalendarDays(key, 1);
    }
  }
  return {
    dateKey: key,
    streetWeekday: input.streetWeekday,
    minDateKey,
    maxDateKey,
    workingWeekdays: [...(input.workingWeekdays ?? [])].sort((a, b) => a - b),
  };
}

/** Whether a picked first visit is allowed: in the window and in season. */
export function isAllowedPlanStart(
  dateKey: string,
  window: Pick<PlanStartWindow, "minDateKey" | "maxDateKey">,
  season: Pick<PlanCadenceSpec, "seasonStartMonth" | "seasonEndMonth">,
): boolean {
  return (
    isDateKey(dateKey) &&
    dateKey >= window.minDateKey &&
    dateKey <= window.maxDateKey &&
    monthInSeason(Number(dateKey.slice(5, 7)), season)
  );
}

/** The suggested start for one address, read from the business's plan visits. */
export async function loadPlanStart(input: {
  providerProfileId: string;
  latitude: number | null;
  longitude: number | null;
  season: Pick<PlanCadenceSpec, "seasonStartMonth" | "seasonEndMonth">;
  now?: Date;
}): Promise<PlanStartWindow> {
  const now = input.now ?? new Date();
  const profile = await prisma.providerProfile.findUnique({
    where: { id: input.providerProfileId },
    select: { timezone: true },
  });
  const todayKey = providerTodayKey(now, resolveProviderTimeZone(profile?.timezone));
  const point = toLatLng(input.latitude, input.longitude);
  let weekday: number | null = null;
  if (point) {
    try {
      weekday = await loadStreetWeekday(input.providerProfileId, point, now);
    } catch (err) {
      // No street day is a fine answer; the sign-up still offers a start day.
      console.warn("[plans] street day lookup failed", err);
    }
  }
  // Always loaded: the start calendar greys out the days the business is closed.
  const workingWeekdays = await loadWorkingWeekdays(input.providerProfileId);
  return suggestPlanStart({
    todayKey,
    season: input.season,
    streetWeekday: weekday,
    workingWeekdays,
  });
}

/**
 * Weekdays the business works: its weekly rows, else the weekdays of its dated
 * rows from today on (the same fallback as /api/availability/weekly).
 */
async function loadWorkingWeekdays(providerProfileId: string): Promise<number[]> {
  try {
    const weekly = await prisma.availability.findMany({
      where: { providerProfileId, isActive: true, date: null },
      select: { dayOfWeek: true },
    });
    if (weekly.length > 0) return [...new Set(weekly.map((r) => r.dayOfWeek))];
    const dated = await prisma.availability.findMany({
      where: { providerProfileId, isActive: true, date: { gte: new Date() } },
      select: { dayOfWeek: true },
      take: 200,
    });
    return [...new Set(dated.map((r) => r.dayOfWeek))];
  } catch (err) {
    console.warn("[plans] weekly hours lookup failed", err);
    return [];
  }
}
