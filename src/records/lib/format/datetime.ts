/**
 * Shared date and time display for jobs, invoices and messages.
 *
 * Two kinds of timestamps exist in Village:
 *  - Wall-clock job times (`Booking.scheduledAt`, invoice due dates): the UTC
 *    fields hold the provider's local clock reading (see
 *    `src/lib/calendar/wall-clock.ts`). Format these with `{ wallClock: true }`
 *    so a 9:00 AM job reads 9:00 AM in every browser time zone.
 *  - Real instants (`createdAt`, message send times): format in the viewer's
 *    time zone (the default).
 */

export type DateTimeOptions = {
  /** Read the UTC fields as the provider's wall clock. */
  wallClock?: boolean;
  /** A real instant shown in this IANA zone (e.g. the provider's), not the viewer's. */
  timeZone?: string;
};

function zone(options?: DateTimeOptions): { timeZone?: string } {
  if (options?.wallClock) return { timeZone: "UTC" };
  return options?.timeZone ? { timeZone: options.timeZone } : {};
}

function toDate(value: Date | string): Date {
  return value instanceof Date ? value : new Date(value);
}

/** "9:00 AM" */
export function formatClockTime(value: Date | string, options?: DateTimeOptions): string {
  return toDate(value).toLocaleTimeString("en-US", {
    hour: "numeric",
    minute: "2-digit",
    ...zone(options),
  });
}

/**
 * "9:00 – 11:00 AM" when both ends share AM/PM, else "11:00 AM – 1:00 PM".
 * Always carries AM/PM so a range never reads as ambiguous.
 */
export function formatTimeRange(
  start: Date | string,
  end: Date | string,
  options?: DateTimeOptions,
): string {
  const a = formatClockTime(start, options);
  const b = formatClockTime(end, options);
  const [aTime, aPeriod] = a.split(" ");
  const [, bPeriod] = b.split(" ");
  if (aPeriod && aPeriod === bPeriod) return `${aTime} – ${b}`;
  return `${a} – ${b}`;
}

/** "Oct 1" in the current year, "Oct 1, 2025" otherwise. */
export function formatShortDate(
  value: Date | string,
  options?: DateTimeOptions & { now?: Date },
): string {
  const date = toDate(value);
  const now = options?.now ?? new Date();
  const year = options?.wallClock ? date.getUTCFullYear() : date.getFullYear();
  const thisYear = options?.wallClock ? now.getUTCFullYear() : now.getFullYear();
  return date.toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    ...(year === thisYear ? {} : { year: "numeric" }),
    ...zone(options),
  });
}

/** "Thu, Oct 1" */
export function formatWeekdayDate(value: Date | string, options?: DateTimeOptions): string {
  return toDate(value).toLocaleDateString("en-US", {
    weekday: "short",
    month: "short",
    day: "numeric",
    ...zone(options),
  });
}

/**
 * Calendar-date keys ("2026-10-08") are dates with no time. Format them as
 * dates, never through `new Date(key)` in local time (that shifts west of UTC
 * to the previous day).
 */
export function formatDateKey(key: string, options?: { now?: Date; long?: boolean }): string {
  const [y, m, d] = key.split("-").map((part) => Number.parseInt(part, 10));
  if (!y || !m || !d) return key;
  const date = new Date(Date.UTC(y, m - 1, d));
  if (options?.long) {
    return date.toLocaleDateString("en-US", {
      month: "long",
      day: "numeric",
      year: "numeric",
      timeZone: "UTC",
    });
  }
  return formatShortDate(date, { wallClock: true, now: options?.now });
}
