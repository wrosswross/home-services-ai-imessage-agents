/**
 * Dashboard scheduling day keys (YYYY-MM-DD).
 *
 * The provider calendar is a naive wall-clock surface: a slot clicked at 9am on
 * July 19 is stored as `2026-07-19T09:00:00.000Z` and bucketed by that date key
 * (`toWallClockDateKey`), not by a real timezone offset.
 *
 * "Today" / "tomorrow" on Jobs, calendar highlight, and the mobile date strip
 * must use the viewer's LOCAL calendar date (`toLocalDateKey`). Using
 * `getUTC*` for those labels drifts after UTC midnight (evening in US zones)
 * so the Jobs tab queries a different day than the calendar column the
 * provider just dropped a job onto.
 *
 * Agent tooling in the messaging side uses the provider IANA timezone for true
 * local-day bounds: that is intentional and separate from this wall-clock UI.
 */

/** Viewer's local calendar day as YYYY-MM-DD. */
export function toLocalDateKey(d: Date = new Date()): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

/**
 * Date key for a stored wall-clock `scheduledAt` (ISO instant whose UTC
 * Y/M/D/H/M encode the calendar slot, not a zoned local time).
 */
export function toWallClockDateKey(d: Date): string {
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, "0");
  const day = String(d.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

/** Add/subtract whole calendar days from a YYYY-MM-DD key (DST-safe). */
export function addCalendarDays(dateKey: string, days: number): string {
  const [y, m, d] = dateKey.split("-").map(Number);
  const dt = new Date(Date.UTC(y ?? 1970, (m ?? 1) - 1, d ?? 1));
  dt.setUTCDate(dt.getUTCDate() + days);
  return toWallClockDateKey(dt);
}

/** Format a YYYY-MM-DD calendar key for display (wall-clock, not zoned). */
export function formatCalendarDayLabel(
  dateKey: string,
  options: Intl.DateTimeFormatOptions = { month: "long", day: "numeric" },
  locale = "en-US",
): string {
  const [y, m, d] = dateKey.split("-").map(Number);
  const dt = new Date(Date.UTC(y ?? 1970, (m ?? 1) - 1, d ?? 1));
  return dt.toLocaleDateString(locale, { ...options, timeZone: "UTC" });
}
