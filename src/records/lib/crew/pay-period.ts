import { addCalendarDays, toLocalDateKey, toWallClockDateKey } from "@/records/lib/calendar/date-keys";

const DATE_KEY_RE = /^\d{4}-\d{2}-\d{2}$/;

export type PayPeriod = {
  fromKey: string;
  toKey: string;
  /** Inclusive UTC midnight of fromKey (wall-clock storage). */
  from: Date;
  /** Inclusive end of toKey (23:59:59.999Z). */
  to: Date;
};

/** True when the string is a calendar day key, not a full ISO timestamp. */
export function isDateKey(value: string): boolean {
  return DATE_KEY_RE.test(value);
}

/**
 * Inclusive local wall-clock pay period.
 * `from`/`to` query params are YYYY-MM-DD. Defaults: last 14 local days through today.
 */
export function parseInclusivePayPeriod(
  fromParam: string | null,
  toParam: string | null,
  now: Date = new Date(),
): PayPeriod {
  const today = toLocalDateKey(now);
  const rawFrom = fromParam && isDateKey(fromParam) ? fromParam : addCalendarDays(today, -13);
  const rawTo = toParam && isDateKey(toParam) ? toParam : today;
  const fromKey = rawFrom <= rawTo ? rawFrom : rawTo;
  const toKey = rawFrom <= rawTo ? rawTo : rawFrom;
  return {
    fromKey,
    toKey,
    from: new Date(`${fromKey}T00:00:00.000Z`),
    to: new Date(`${toKey}T23:59:59.999Z`),
  };
}

/** JobDay wall-clock date, including overnight sessions that finish the next calendar day. */
export function jobDateKey(input: { jobDayStartsAt?: Date | null; scheduledAt: Date }): string {
  return toWallClockDateKey(input.jobDayStartsAt ?? input.scheduledAt);
}

export function isInPayPeriod(dateKey: string, period: PayPeriod): boolean {
  return dateKey >= period.fromKey && dateKey <= period.toKey;
}
