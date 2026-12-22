/** YYYY-MM-DD for `date` in an IANA timezone. Used for crew "today" legal JobDays. */
export function dateKeyInTimeZone(date: Date, timeZone: string): string {
  try {
    return new Intl.DateTimeFormat("en-CA", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(date);
  } catch {
    return date.toISOString().slice(0, 10);
  }
}

/** Wall-clock date key matching JobDay.startsAt storage. */
export function wallClockDateKey(startsAt: Date): string {
  return startsAt.toISOString().slice(0, 10);
}
