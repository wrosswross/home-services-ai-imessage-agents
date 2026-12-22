import { getZonedParts } from "./timezone";
import { isInSeason } from "./season";

/**
 * Which season a seasonal plan is paid for through.
 *
 * A season is named by the year it starts in: for Mar to Nov, season 2027 is
 * Mar 2027 to Nov 2027; for a wrapping Nov to Mar season, season 2026 is
 * Nov 2026 to Mar 2027. `ServiceAgreement.renewedThroughSeason` stores the last
 * season the customer agreed to, and no plan visit is ever made for a later
 * season until a renewal (customer's yes) moves the marker forward.
 *
 * The SQL backfill in
 * `prisma/migrations/20261127120000_service_agreement_renewed_through_season`
 * mirrors these functions; keep the two in step.
 */

export type SeasonMonths = {
  startMonth: number | null | undefined;
  endMonth: number | null | undefined;
};

/** True when the plan has a season (both months set); false means year-round. */
export function isSeasonal(season: SeasonMonths | null | undefined): season is {
  startMonth: number;
  endMonth: number;
} {
  return season?.startMonth != null && season?.endMonth != null;
}

const yearMonthIn = (date: Date, timeZone: string): { year: number; month: number } => {
  const parts = getZonedParts(date, timeZone);
  return { year: parts.year, month: parts.month };
};

/**
 * The season `date` falls in, named by its start year. Null when the date is
 * off-season or the plan is year-round.
 */
export function seasonYearOf(
  date: Date,
  season: SeasonMonths,
  timeZone: string = "UTC",
): number | null {
  if (!isSeasonal(season)) return null;
  const { year, month } = yearMonthIn(date, timeZone);
  if (!isInSeason(month, season.startMonth, season.endMonth)) return null;
  // Wrapping season: Jan to endMonth belong to the season that started last year.
  if (season.startMonth > season.endMonth && month <= season.endMonth) return year - 1;
  return year;
}

/** The season containing `date`, or the next one to start after it. Null when year-round. */
export function currentOrNextSeasonYear(
  date: Date,
  season: SeasonMonths,
  timeZone: string = "UTC",
): number | null {
  if (!isSeasonal(season)) return null;
  const inSeason = seasonYearOf(date, season, timeZone);
  if (inSeason != null) return inSeason;
  const { year, month } = yearMonthIn(date, timeZone);
  // Off-season. Non-wrapping: before the start it's this year's season, after
  // the end it's next year's. Wrapping: the off months sit mid-year, so the
  // next season starts later this year.
  if (season.startMonth <= season.endMonth && month > season.endMonth) return year + 1;
  return year;
}

/** The season containing `date`, or the last one that ended before it. Null when year-round. */
export function currentOrLastSeasonYear(
  date: Date,
  season: SeasonMonths,
  timeZone: string = "UTC",
): number | null {
  if (!isSeasonal(season)) return null;
  const inSeason = seasonYearOf(date, season, timeZone);
  if (inSeason != null) return inSeason;
  return (currentOrNextSeasonYear(date, season, timeZone) as number) - 1;
}

/**
 * Whether a plan visit on `date` is covered. Year-round plans: always. Seasonal
 * plans: only in-season dates in a season up to `renewedThroughSeason`. A
 * seasonal plan with no marker is not covered (fail closed); callers resolve a
 * missing marker with `initialRenewedThroughSeason` first.
 */
export function isDateCoveredByPlan(input: {
  season: SeasonMonths | null | undefined;
  renewedThroughSeason: number | null | undefined;
  date: Date;
  timeZone?: string;
}): boolean {
  if (!isSeasonal(input.season)) return true;
  const seasonYear = seasonYearOf(input.date, input.season, input.timeZone ?? "UTC");
  if (seasonYear == null) return false;
  if (input.renewedThroughSeason == null) return false;
  return seasonYear <= input.renewedThroughSeason;
}

/**
 * The marker a new seasonal plan starts with: the season of its first visit
 * (or the next season, when the first visit is booked off-season). Null for
 * year-round plans.
 */
export function initialRenewedThroughSeason(
  season: SeasonMonths,
  firstVisitAt: Date,
  timeZone: string = "UTC",
): number | null {
  return currentOrNextSeasonYear(firstVisitAt, season, timeZone);
}

/**
 * The marker for a plan that was already running before the marker existed,
 * or whose season months were just changed: its first visit's season, or the
 * season running now (or just ended), whichever is later. A plan running this
 * season keeps running to its end; the next season waits for a renewal.
 * Mirrors the migration's SQL backfill.
 */
export function carriedRenewedThroughSeason(input: {
  season: SeasonMonths;
  firstVisitAt: Date;
  now: Date;
  timeZone?: string;
}): number | null {
  const tz = input.timeZone ?? "UTC";
  const first = currentOrNextSeasonYear(input.firstVisitAt, input.season, tz);
  const current = currentOrLastSeasonYear(input.now, input.season, tz);
  if (first == null || current == null) return null;
  return Math.max(first, current);
}
