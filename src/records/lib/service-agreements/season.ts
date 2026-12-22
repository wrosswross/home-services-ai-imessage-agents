/**
 * Whether `month` (1–12) falls in the inclusive season window.
 * Null start/end = always in season. Handles wrap (e.g. Nov–Mar).
 */
export function isInSeason(
  month: number,
  seasonStart: number | null | undefined,
  seasonEnd: number | null | undefined,
): boolean {
  if (month < 1 || month > 12) {
    throw new RangeError("month must be 1–12");
  }
  if (seasonStart == null || seasonEnd == null) {
    return true;
  }
  if (seasonStart < 1 || seasonStart > 12 || seasonEnd < 1 || seasonEnd > 12) {
    throw new RangeError("season months must be 1–12");
  }
  if (seasonStart <= seasonEnd) {
    return month >= seasonStart && month <= seasonEnd;
  }
  // Wrap: e.g. start=11 (Nov), end=3 (Mar) → Nov,Dec,Jan,Feb,Mar
  return month >= seasonStart || month <= seasonEnd;
}

/** Calendar month (1–12) of `date` in an IANA `timeZone`. */
export function monthInTimeZone(date: Date, timeZone: string): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    month: "numeric",
  }).formatToParts(date);
  const raw = parts.find((p) => p.type === "month")?.value;
  return raw ? Number(raw) : date.getUTCMonth() + 1;
}

/** Season check using the calendar month of `date` in `timeZone`. */
export function isDateInSeason(
  date: Date,
  seasonStartMonth: number | null | undefined,
  seasonEndMonth: number | null | undefined,
  timeZone: string = "UTC",
): boolean {
  return isInSeason(monthInTimeZone(date, timeZone), seasonStartMonth, seasonEndMonth);
}

/** @deprecated Prefer isInSeason: kept for callers that used the old name. */
export const isMonthInSeason = isInSeason;

/** @deprecated Prefer monthInTimeZone. */
export const zonedMonth = monthInTimeZone;
