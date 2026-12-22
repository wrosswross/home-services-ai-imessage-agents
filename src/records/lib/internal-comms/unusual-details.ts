// Details worth one short question before a job is written.
// Times follow R3: stored values carry the provider's wall-clock digits in UTC
// fields, so hours and dates are read with getUTC*.
import { isProviderWallClockPast, providerInstantToWallClock } from "@/records/lib/calendar/wall-clock";
import { prisma } from "@/records/lib/prisma";

export const NIGHT_START_HOUR = 21;
export const NIGHT_END_HOUR = 6;
export const FAR_FUTURE_DAYS = 60;
export const LONG_DURATION_MIN = 8 * 60;

export type UnusualDetail = {
  code: "outside_hours" | "night" | "past" | "far_future" | "long_duration";
  message: string;
};

export type HoursWindow = {
  dayOfWeek: number;
  date: Date | null;
  startTime: Date;
  endTime: Date;
};

function minutesOfDay(value: Date): number {
  return value.getUTCHours() * 60 + value.getUTCMinutes();
}

function dateKey(value: Date): string {
  return value.toISOString().slice(0, 10);
}

/**
 * Inside the owner's hours for that day. Date-specific rows replace the
 * weekday template for that date. An owner who never set hours has no
 * "outside" to be in, so the check passes.
 */
export function isWithinHours(start: Date, windows: HoursWindow[]): boolean {
  if (windows.length === 0) return true;
  const key = dateKey(start);
  const dated = windows.filter((w) => w.date && dateKey(w.date) === key);
  const forDay =
    dated.length > 0 ? dated : windows.filter((w) => !w.date && w.dayOfWeek === start.getUTCDay());
  const minute = minutesOfDay(start);
  return forDay.some(
    (w) => minute >= minutesOfDay(w.startTime) && minute < minutesOfDay(w.endTime),
  );
}

export function findUnusualDetails(input: {
  scheduledAt: Date;
  durationMin: number | null;
  timezone: string | null;
  windows: HoursWindow[];
  now?: Date;
}): UnusualDetail[] {
  const now = input.now ?? new Date();
  const issues: UnusualDetail[] = [];
  const hour = input.scheduledAt.getUTCHours();

  if (hour >= NIGHT_START_HOUR || hour < NIGHT_END_HOUR) {
    issues.push({ code: "night", message: "The start time is between 9pm and 6am." });
  } else if (!isWithinHours(input.scheduledAt, input.windows)) {
    issues.push({ code: "outside_hours", message: "The start time is outside your hours." });
  }

  if (isProviderWallClockPast(input.scheduledAt, input.timezone, now)) {
    issues.push({ code: "past", message: "The date has already passed." });
  } else {
    const today = providerInstantToWallClock(now, input.timezone);
    const days = (input.scheduledAt.getTime() - today.getTime()) / 86_400_000;
    if (days > FAR_FUTURE_DAYS) {
      issues.push({ code: "far_future", message: "The date is more than 60 days out." });
    }
  }

  if (input.durationMin != null && input.durationMin > LONG_DURATION_MIN) {
    issues.push({ code: "long_duration", message: "The job is longer than 8 hours." });
  }
  return issues;
}

export async function loadHoursWindows(providerProfileId: string): Promise<HoursWindow[]> {
  return prisma.availability.findMany({
    where: { providerProfileId, isActive: true },
    select: { dayOfWeek: true, date: true, startTime: true, endTime: true },
  });
}
