import { nextOccurrence } from "@/records/inngest/functions/recurrence-generator";

import { isSeasonal, seasonYearOf, type SeasonMonths } from "../season-coverage";
import { fromZonedParts, getZonedParts } from "../timezone";

/**
 * Dates for one season's renewal, all in the provider's zone. A season is
 * named by the year it starts in (see season-coverage.ts).
 */

/** Midnight on the first day of the season's start month. */
export function seasonStartDate(seasonYear: number, startMonth: number, timeZone: string): Date {
  return fromZonedParts(
    { year: seasonYear, month: startMonth, day: 1, hour: 0, minute: 0, second: 0 },
    timeZone,
  );
}

/** Midnight on the first day after the season's last month. */
export function seasonEndExclusive(
  seasonYear: number,
  season: { startMonth: number; endMonth: number },
  timeZone: string,
): Date {
  const endYear = season.startMonth > season.endMonth ? seasonYear + 1 : seasonYear;
  const month = season.endMonth === 12 ? 1 : season.endMonth + 1;
  const year = season.endMonth === 12 ? endYear + 1 : endYear;
  return fromZonedParts({ year, month, day: 1, hour: 0, minute: 0, second: 0 }, timeZone);
}

export type PlanCadence = {
  /** First visit on the plan's rule (the anchor every later visit steps from). */
  anchor: Date;
  frequency: string;
  interval: number;
  endDate: Date | null;
};

const MAX_STEPS = 2000;

/** Every visit the plan's rule makes in `seasonYear`, in order. */
export function visitsInSeason(
  cadence: PlanCadence,
  season: SeasonMonths,
  seasonYear: number,
  timeZone: string,
): Date[] {
  if (!isSeasonal(season)) return [];
  const out: Date[] = [];
  let cursor = new Date(cadence.anchor);
  for (let i = 0; i < MAX_STEPS; i++) {
    if (cadence.endDate && cursor.getTime() > cadence.endDate.getTime()) break;
    const year = seasonYearOf(cursor, season, timeZone);
    if (year != null && year > seasonYear) break;
    if (year === seasonYear) out.push(new Date(cursor));
    cursor = nextOccurrence(cursor, cadence.frequency, cadence.interval, timeZone);
  }
  return out;
}

/** Day `day` of the month before `month` in `year`, at hh:mm local. */
function dayOfMonthBefore(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  timeZone: string,
): Date {
  const prevMonth = month === 1 ? 12 : month - 1;
  const prevYear = month === 1 ? year - 1 : year;
  return fromZonedParts(
    { year: prevYear, month: prevMonth, day, hour, minute, second: 0 },
    timeZone,
  );
}

/** 23:59:59 local on the day `date` falls on. */
function endOfLocalDay(date: Date, timeZone: string): Date {
  const p = getZonedParts(date, timeZone);
  return fromZonedParts({ ...p, hour: 23, minute: 59, second: 59 }, timeZone);
}

const DAY_MS = 24 * 60 * 60 * 1000;
/** Customers get at least a week to answer. */
const MIN_ANSWER_DAYS = 7;
/** A reminder only makes sense a few days after the ask. */
const MIN_REMINDER_GAP_DAYS = 3;

export type RenewalSchedule = {
  /** When the ask goes out (comms sends it, quiet hours permitting). */
  noticeAt: Date;
  /** The one reminder; null when there is no room for it. */
  remindAt: Date | null;
  /** End of the last day to answer. */
  respondBy: Date;
};

/**
 * When the ask, the reminder and the deadline fall for a season starting in
 * `startMonth` of `seasonYear`. For a March season: the reminder on Feb 8 at
 * 10:00 and the deadline at the end of Feb 15. The ask goes out now, but not
 * before the season running now has ended (a March to November plan is asked
 * in December). Returns null when the deadline would land on or after the
 * new season's first visit: it's too late to ask.
 */
export function renewalSchedule(input: {
  seasonYear: number;
  season: { startMonth: number; endMonth: number };
  firstVisitAt: Date;
  now: Date;
  timeZone: string;
}): RenewalSchedule | null {
  const { seasonYear, season, timeZone, now, firstVisitAt } = input;
  const lastSeasonEnd = seasonEndExclusive(seasonYear - 1, season, timeZone);
  const lastSeasonEndParts = getZonedParts(lastSeasonEnd, timeZone);
  const earliestNotice = fromZonedParts(
    { ...lastSeasonEndParts, hour: 10, minute: 0, second: 0 },
    timeZone,
  );
  const noticeAt = now.getTime() > earliestNotice.getTime() ? now : earliestNotice;

  let respondBy = endOfLocalDay(
    dayOfMonthBefore(seasonYear, season.startMonth, 15, 12, 0, timeZone),
    timeZone,
  );
  if (respondBy.getTime() < noticeAt.getTime() + MIN_ANSWER_DAYS * DAY_MS) {
    respondBy = endOfLocalDay(new Date(noticeAt.getTime() + MIN_ANSWER_DAYS * DAY_MS), timeZone);
  }
  if (respondBy.getTime() >= firstVisitAt.getTime()) return null;

  let remindAt: Date | null = dayOfMonthBefore(seasonYear, season.startMonth, 8, 10, 0, timeZone);
  if (
    remindAt.getTime() < noticeAt.getTime() + MIN_REMINDER_GAP_DAYS * DAY_MS ||
    remindAt.getTime() >= respondBy.getTime()
  ) {
    remindAt = null;
  }
  return { noticeAt, remindAt, respondBy };
}
