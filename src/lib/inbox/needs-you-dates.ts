// Dates Vinny's tools put on every Needs You item and customer thread
//. A full date, in the business's time zone, so Vinny
// never reads "Tuesday at 7 AM" as next Tuesday.

function yearIn(date: Date, timezone: string): string {
  return new Intl.DateTimeFormat("en-US", { timeZone: timezone, year: "numeric" }).format(date);
}

/** "Jul 16", or "Jul 16, 2025" when it is not this year. */
export function formatCameIn(date: Date, timezone: string, now: Date): string {
  const sameYear = yearIn(date, timezone) === yearIn(now, timezone);
  return new Intl.DateTimeFormat("en-US", {
    timeZone: timezone,
    month: "short",
    day: "numeric",
    ...(sameYear ? {} : { year: "numeric" }),
  }).format(date);
}

/** "Tue, Nov 24 at 7 AM" (minutes only when not on the hour). */
export function formatRequestedTime(date: Date, timezone: string, now: Date): string {
  const sameYear = yearIn(date, timezone) === yearIn(now, timezone);
  const day = new Intl.DateTimeFormat("en-US", {
    timeZone: timezone,
    weekday: "short",
    month: "short",
    day: "numeric",
    ...(sameYear ? {} : { year: "numeric" }),
  }).format(date);
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: timezone,
    hour: "numeric",
    minute: "2-digit",
  }).formatToParts(date);
  const hour = parts.find((p) => p.type === "hour")?.value ?? "";
  const minute = parts.find((p) => p.type === "minute")?.value ?? "00";
  const period = parts.find((p) => p.type === "dayPeriod")?.value ?? "";
  const time = minute === "00" ? `${hour} ${period}` : `${hour}:${minute} ${period}`;
  return `${day} at ${time.trim()}`;
}

/** ", asked for Tue, Nov 24 at 7 AM (already past)" or "" when no time was picked. */
export function requestedTimeClause(
  requestedStartIso: string | null | undefined,
  timezone: string,
  now: Date,
): string {
  if (!requestedStartIso) return "";
  const date = new Date(requestedStartIso);
  if (Number.isNaN(date.getTime())) return "";
  const past = date.getTime() < now.getTime() ? " (already past)" : "";
  return `, asked for ${formatRequestedTime(date, timezone, now)}${past}`;
}


/** ", came in Jul 16", or "" when the date is missing or bad (never throw in a tool). */
export function cameInClause(value: string | Date | null | undefined, timezone: string, now: Date): string {
  if (!value) return "";
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return `, came in ${formatCameIn(date, timezone, now)}`;
}
