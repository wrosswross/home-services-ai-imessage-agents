import {
  fromZonedParts,
  getZonedParts,
  resolveProviderTimeZone,
} from "@/records/lib/service-agreements/timezone";

/**
 * Calendar jobs store their displayed wall-clock fields in UTC columns.
 * Convert those fields into the real instant for the provider's timezone
 * before comparing them with Date.now().
 */
export function wallClockToProviderInstant(
  value: Date | string,
  providerTimeZone: string | null | undefined,
): Date {
  const stored = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(stored.getTime())) return new Date(Number.NaN);

  return fromZonedParts(
    {
      year: stored.getUTCFullYear(),
      month: stored.getUTCMonth() + 1,
      day: stored.getUTCDate(),
      hour: stored.getUTCHours(),
      minute: stored.getUTCMinutes(),
      second: stored.getUTCSeconds(),
    },
    resolveProviderTimeZone(providerTimeZone),
  );
}

/** Inverse of wallClockToProviderInstant: a real instant as stored wall-clock fields. */
export function providerInstantToWallClock(
  instant: Date,
  providerTimeZone: string | null | undefined,
): Date {
  const p = getZonedParts(instant, resolveProviderTimeZone(providerTimeZone));
  return new Date(Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second));
}

const COMPACT_US_ZONE: Record<string, string> = {
  "America/New_York": "ET",
  "America/Chicago": "CT",
  "America/Denver": "MT",
  "America/Los_Angeles": "PT",
  "America/Phoenix": "MST",
  "America/Anchorage": "AKT",
  "Pacific/Honolulu": "HST",
};

function formatHourMinute(hour: number, minute: number): string {
  let h = hour;
  const ampm = h >= 12 ? "pm" : "am";
  if (h > 12) h -= 12;
  if (h === 0) h = 12;
  const mm = minute === 0 ? "" : `:${String(minute).padStart(2, "0")}`;
  return `${h}${mm}${ampm}`;
}

/** UTC digits of a stored slot: 14:30Z → "2:30pm". */
export function formatBookingWallClock(value: Date | string): string {
  const stored = value instanceof Date ? value : new Date(value);
  return formatHourMinute(stored.getUTCHours(), stored.getUTCMinutes());
}

/**
 * Calendar slot plus the provider's zone, e.g. "2:30pm ET" / "2:30pm CT" /
 * "2:30pm MT" / "2:30pm PT". Same stored face in every zone.
 */
export function formatBookingSlotLabel(
  value: Date | string,
  providerTimeZone: string | null | undefined,
): string {
  const stored = value instanceof Date ? value : new Date(value);
  const timezone = resolveProviderTimeZone(providerTimeZone);
  const time = formatBookingWallClock(stored);
  // No provider zone on file resolves to UTC; "9:00 AM UTC" reads as wrong to
  // a customer or crew member, so show the bare wall-clock time instead.
  if (timezone === "UTC") return time;
  const compact = COMPACT_US_ZONE[timezone];
  if (compact) return `${time} ${compact}`;
  try {
    const probe = new Date(
      Date.UTC(stored.getUTCFullYear(), stored.getUTCMonth(), stored.getUTCDate(), 12),
    );
    const name = new Intl.DateTimeFormat("en-US", {
      timeZone: timezone,
      timeZoneName: "short",
    })
      .formatToParts(probe)
      .find((part) => part.type === "timeZoneName")?.value;
    return name ? `${time} ${name}` : time;
  } catch {
    return time;
  }
}

/** "Sat, Sep 5 at 2:30pm CT" for customer/crew copy. Date is the stored day. */
export function formatBookingDateTimeLabel(
  value: Date | string,
  providerTimeZone: string | null | undefined,
  locale = "en-US",
): string {
  const stored = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(stored.getTime())) return "the scheduled time";
  const dateLabel = new Intl.DateTimeFormat(locale, {
    timeZone: "UTC",
    weekday: "short",
    month: "short",
    day: "numeric",
  }).format(stored);
  return `${dateLabel} at ${formatBookingSlotLabel(stored, providerTimeZone)}`;
}

export function isProviderWallClockPast(
  value: Date | string,
  providerTimeZone: string | null | undefined,
  now: Date = new Date(),
): boolean {
  const instant = wallClockToProviderInstant(value, providerTimeZone);
  return !Number.isNaN(instant.getTime()) && instant.getTime() < now.getTime();
}
