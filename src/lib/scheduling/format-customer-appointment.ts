import {
  compactZoneAbbreviation,
  formatBookingSlotLabel,
  formatInProviderTz,
} from "@/lib/scheduling/timezone";

const DEFAULT_LOCALE = "en-US";
const DEFAULT_TIMEZONE = "America/New_York";
const FALLBACK_LABEL = "the scheduled time";

/** True when `value` ends with Z or an explicit ±hh:mm offset. */
export function isOffsetAwareIso(value: string): boolean {
  return /(?:Z|[+-]\d{2}:\d{2})$/.test(value.trim());
}

function validTimezoneOrDefault(timezone: string): string {
  try {
    new Intl.DateTimeFormat(DEFAULT_LOCALE, { timeZone: timezone }).format(0);
    return timezone;
  } catch {
    return DEFAULT_TIMEZONE;
  }
}

/**
 * Format a Village wall-clock Date for customer copy.
 *
 * Expects a wall-clock Date: a 1pm ET slot is stored as `2026-09-16T13:00:00.000Z`
 * (UTC hours are the clock face, not a real instant). Reads `getUTCHours()` via
 * `formatBookingSlotLabel` and tags ET / CT / MT / PT. Do not pass an
 * offset-aware ISO such as `2026-09-16T13:00:00-04:00` (that is 17:00Z and
 * would print 5pm ET). Use `formatCustomerAppointmentInstant` for those.
 */
export function formatCustomerAppointment(
  value: Date | string,
  options: {
    timezone: string;
    locale?: string;
  },
): string {
  const date = value instanceof Date ? value : new Date(value);
  if (!Number.isFinite(date.getTime())) return FALLBACK_LABEL;

  const locale = options.locale ?? DEFAULT_LOCALE;
  const timezone = validTimezoneOrDefault(options.timezone);

  try {
    const dateLabel = new Intl.DateTimeFormat(locale, {
      timeZone: "UTC",
      weekday: "short",
      month: "short",
      day: "numeric",
    }).format(date);
    return `${dateLabel} at ${formatBookingSlotLabel(date, timezone)}`;
  } catch {
    return FALLBACK_LABEL;
  }
}

/**
 * Format a true instant in the provider IANA zone for customer copy.
 *
 * Expects a real instant: `2026-09-16T13:00:00-04:00` (1pm ET, 17:00Z) or
 * `2026-09-16T17:00:00.000Z`. Converts weekday/month/day and hour/minute
 * through `timezone` so the clock face matches the zone. A wall-clock
 * `2026-09-16T13:00:00.000Z` would print as 9am ET here and is the wrong
 * input; use `formatCustomerAppointment` for those.
 */
export function formatCustomerAppointmentInstant(
  value: Date | string,
  options: {
    timezone: string;
    locale?: string;
  },
): string {
  const date = value instanceof Date ? value : new Date(value);
  if (!Number.isFinite(date.getTime())) return FALLBACK_LABEL;

  const locale = options.locale ?? DEFAULT_LOCALE;
  const timezone = validTimezoneOrDefault(options.timezone);

  try {
    const dateLabel = new Intl.DateTimeFormat(locale, {
      timeZone: timezone,
      weekday: "short",
      month: "short",
      day: "numeric",
    }).format(date);
    const time = formatInProviderTz(date, timezone);
    const zone = compactZoneAbbreviation(timezone, date);
    return zone ? `${dateLabel} at ${time} ${zone}` : `${dateLabel} at ${time}`;
  } catch {
    return FALLBACK_LABEL;
  }
}
