// Time off: whole days the owner is not working (a day off, a vacation).
// Stored as blocked AvailabilityOverride rows, one per date, which the public
// booking page and quote scheduling already honour. Dates are the provider's
// own calendar dates (YYYY-MM-DD); nothing here shifts them by timezone.

import { isActiveBlocker } from "@/records/lib/booking/holds";
import { loadSlotConflictRows } from "@/records/lib/jobs/job-days";
import { prisma } from "@/records/lib/prisma";
import { getZonedParts, resolveProviderTimeZone } from "@/records/lib/service-agreements/timezone";

import {
  OVERRIDE_DATE_REGEX,
  overrideFields,
  parseOverrideDate,
  toOverrideDateString,
} from "./overrides";

/** Longest single stretch one request may block or clear. */
export const MAX_TIME_OFF_DAYS = 366;

const DAY_MS = 86_400_000;

export type TimeOffRange = { startDate: string; endDate: string; days: number };

/** A checked stretch of dates: first, last, and every date between. */
export type TimeOffSpan = { startDate: string; endDate: string; dates: string[] };

export type TimeOffAddResult = {
  applied: boolean;
  startDate: string;
  endDate: string;
  days: number;
  /** Days in the range that were already off before this request. */
  alreadyOff: number;
  /** Jobs already on the calendar in the range. Time off does not move them. */
  jobsBooked: Array<{ date: string; jobs: number }>;
  /** One-off open dates in the range. Those win over time off on the page. */
  stillOpenDates: string[];
};

export type TimeOffRemoveResult = {
  applied: boolean;
  startDate: string;
  endDate: string;
  /** The time off inside the range that is (or would be) cleared. */
  removed: TimeOffRange[];
  removedDays: number;
};

const pad = (n: number) => String(n).padStart(2, "0");

/** Today's calendar date where the provider is. */
export function todayForProvider(timezone: string | null | undefined, now = new Date()): string {
  const p = getZonedParts(now, resolveProviderTimeZone(timezone));
  return `${p.year}-${pad(p.month)}-${pad(p.day)}`;
}

function isRealDate(date: string): boolean {
  if (!OVERRIDE_DATE_REGEX.test(date)) return false;
  const parsed = parseOverrideDate(date);
  return !Number.isNaN(parsed.getTime()) && toOverrideDateString(parsed) === date;
}

/** Every date from start to end, both included. */
export function resolveTimeOffDates(
  startDate: string,
  endDate: string | null | undefined,
): ({ ok: true } & TimeOffSpan) | { ok: false; error: string } {
  const end = endDate ?? startDate;
  if (!isRealDate(startDate) || !isRealDate(end)) {
    return { ok: false, error: "Dates must be real calendar dates in YYYY-MM-DD form." };
  }
  const startMs = parseOverrideDate(startDate).getTime();
  const endMs = parseOverrideDate(end).getTime();
  if (endMs < startMs) {
    return { ok: false, error: "The end date is before the start date." };
  }
  const days = Math.round((endMs - startMs) / DAY_MS) + 1;
  if (days > MAX_TIME_OFF_DAYS) {
    return {
      ok: false,
      error: `That is ${days} days. Time off can cover at most ${MAX_TIME_OFF_DAYS} days at once.`,
    };
  }
  const dates: string[] = [];
  for (let i = 0; i < days; i++) dates.push(toOverrideDateString(new Date(startMs + i * DAY_MS)));
  return { ok: true, startDate, endDate: end, dates };
}

/** Collapse sorted dates into runs of consecutive days. */
export function groupIntoRanges(dates: string[]): TimeOffRange[] {
  const sorted = [...new Set(dates)].sort();
  const ranges: TimeOffRange[] = [];
  for (const date of sorted) {
    const last = ranges[ranges.length - 1];
    if (
      last &&
      parseOverrideDate(date).getTime() - parseOverrideDate(last.endDate).getTime() === DAY_MS
    ) {
      last.endDate = date;
      last.days += 1;
    } else {
      ranges.push({ startDate: date, endDate: date, days: 1 });
    }
  }
  return ranges;
}

function rangeWhere(providerProfileId: string, span: TimeOffSpan) {
  return {
    providerProfileId,
    date: { gte: parseOverrideDate(span.startDate), lte: parseOverrideDate(span.endDate) },
  };
}

/** Time off from `fromDate` on, as runs of consecutive days. */
export async function listTimeOff(
  providerProfileId: string,
  fromDate: string,
): Promise<TimeOffRange[]> {
  const rows = await prisma.availabilityOverride.findMany({
    where: { providerProfileId, isBlocked: true, date: { gte: parseOverrideDate(fromDate) } },
    orderBy: { date: "asc" },
    select: { date: true },
  });
  return groupIntoRanges(rows.map((r) => toOverrideDateString(r.date)));
}

/**
 * Block every date in `span` (from resolveTimeOffDates). With dryRun nothing
 * is written; the result is what the save would report.
 */
export async function addTimeOff(
  providerProfileId: string,
  span: TimeOffSpan,
  options: { dryRun: boolean },
): Promise<TimeOffAddResult> {
  const { dates } = span;
  const where = rangeWhere(providerProfileId, span);
  const windowStart = parseOverrideDate(span.startDate);
  const windowEnd = new Date(parseOverrideDate(span.endDate).getTime() + DAY_MS);

  const [existing, oneOffOpen, jobRows] = await Promise.all([
    prisma.availabilityOverride.findMany({
      where: { ...where, isBlocked: true },
      select: { date: true },
    }),
    // Per-date hours rows are read before overrides everywhere availability is
    // computed, so a blocked day with one of these still shows as open.
    prisma.availability.findMany({
      where: { providerProfileId, isActive: true, date: { gte: windowStart, lt: windowEnd } },
      select: { date: true },
    }),
    loadSlotConflictRows(prisma, providerProfileId, windowStart, windowEnd),
  ]);

  const jobsByDate = new Map<string, number>();
  for (const row of jobRows) {
    if (!isActiveBlocker(row)) continue;
    const date = toOverrideDateString(row.scheduledAt);
    jobsByDate.set(date, (jobsByDate.get(date) ?? 0) + 1);
  }

  if (!options.dryRun) {
    const blocked = overrideFields({ isBlocked: true });
    await prisma.$transaction([
      prisma.availabilityOverride.updateMany({ where, data: blocked }),
      prisma.availabilityOverride.createMany({
        data: dates.map((date) => ({
          providerProfileId,
          date: parseOverrideDate(date),
          ...blocked,
        })),
        skipDuplicates: true,
      }),
    ]);
  }

  return {
    applied: !options.dryRun,
    startDate: span.startDate,
    endDate: span.endDate,
    days: dates.length,
    alreadyOff: existing.length,
    jobsBooked: [...jobsByDate.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([date, jobs]) => ({ date, jobs })),
    stillOpenDates: [
      ...new Set(oneOffOpen.flatMap((r) => (r.date ? [toOverrideDateString(r.date)] : []))),
    ].sort(),
  };
}

/**
 * Clear time off inside `span`. Only blocked days are removed; a date with
 * custom hours set in the app is left alone.
 */
export async function removeTimeOff(
  providerProfileId: string,
  span: TimeOffSpan,
  options: { dryRun: boolean },
): Promise<TimeOffRemoveResult> {
  const where = { ...rangeWhere(providerProfileId, span), isBlocked: true };
  const rows = await prisma.availabilityOverride.findMany({ where, select: { date: true } });
  const removed = groupIntoRanges(rows.map((r) => toOverrideDateString(r.date)));
  if (!options.dryRun && rows.length > 0) {
    await prisma.availabilityOverride.deleteMany({ where });
  }
  return {
    applied: !options.dryRun && rows.length > 0,
    startDate: span.startDate,
    endDate: span.endDate,
    removed,
    removedDays: rows.length,
  };
}
