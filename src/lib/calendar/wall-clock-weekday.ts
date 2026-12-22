/**
 * Village calendar days are naive wall-clock stored as UTC Y/M/D/H/M.
 * A Monday 9:00 slot is 09:00:00.000Z on that calendar date, not a TZ convert.
 */

/** 0 = Sunday … 6 = Saturday, matching RecurrenceRule.dayOfWeek. */
export function nextWeekdayWallClock(
  weekday: number,
  hour: number,
  minute = 0,
  now = new Date(),
): Date {
  const y = now.getUTCFullYear();
  const m = now.getUTCMonth();
  const d = now.getUTCDate();
  const todayDow = new Date(Date.UTC(y, m, d)).getUTCDay();
  let add = (weekday - todayDow + 7) % 7;
  if (add === 0) {
    const sameDay = new Date(Date.UTC(y, m, d, hour, minute, 0, 0));
    if (sameDay.getTime() <= now.getTime()) add = 7;
  }
  return new Date(Date.UTC(y, m, d + add, hour, minute, 0, 0));
}

export function addCalendarMonthsUtc(start: Date, months: number): Date {
  const out = new Date(start.getTime());
  out.setUTCMonth(out.getUTCMonth() + months);
  return out;
}
