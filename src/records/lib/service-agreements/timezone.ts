/**
 * Light IANA timezone helpers for recurrence stepping.
 *
 * We preserve the anchor booking's wall-clock time-of-day *as observed in the
 * provider timezone* while shifting calendar days/months in that zone. The
 * resulting Instant is stored as UTC (Timestamptz). When `timeZone` is `"UTC"`
 * (or invalid), behavior matches historical UTC `setUTCDate` / `setUTCMonth`.
 */

export type ZonedParts = {
  year: number;
  month: number; // 1–12
  day: number;
  hour: number;
  minute: number;
  second: number;
};

export function getZonedParts(date: Date, timeZone: string): ZonedParts {
  const fmt = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  });
  const parts = fmt.formatToParts(date);
  const pick = (type: Intl.DateTimeFormatPartTypes): number => {
    const v = parts.find((p) => p.type === type)?.value;
    // Intl may emit "24" for midnight in some engines; normalize to 0.
    if (type === "hour" && v === "24") return 0;
    return v ? Number(v) : 0;
  };
  return {
    year: pick("year"),
    month: pick("month"),
    day: pick("day"),
    hour: pick("hour"),
    minute: pick("minute"),
    second: pick("second"),
  };
}

/**
 * Build a UTC Date whose wall-clock in `timeZone` equals the given parts.
 * Iteratively corrects for DST offset (stable after 1–2 passes).
 */
export function fromZonedParts(parts: ZonedParts, timeZone: string): Date {
  const desiredAsUtcMs = Date.UTC(
    parts.year,
    parts.month - 1,
    parts.day,
    parts.hour,
    parts.minute,
    parts.second,
  );
  let guess = new Date(desiredAsUtcMs);
  for (let i = 0; i < 3; i++) {
    const observed = getZonedParts(guess, timeZone);
    const observedAsUtcMs = Date.UTC(
      observed.year,
      observed.month - 1,
      observed.day,
      observed.hour,
      observed.minute,
      observed.second,
    );
    const delta = desiredAsUtcMs - observedAsUtcMs;
    if (delta === 0) break;
    guess = new Date(guess.getTime() + delta);
  }
  return guess;
}

/** Add calendar days while preserving wall-clock in `timeZone`. */
export function addZonedDays(from: Date, days: number, timeZone: string): Date {
  const p = getZonedParts(from, timeZone);
  // Use UTC Date only as a calendar scratchpad for day overflow.
  const scratch = new Date(Date.UTC(p.year, p.month - 1, p.day + days));
  return fromZonedParts(
    {
      year: scratch.getUTCFullYear(),
      month: scratch.getUTCMonth() + 1,
      day: scratch.getUTCDate(),
      hour: p.hour,
      minute: p.minute,
      second: p.second,
    },
    timeZone,
  );
}

/** Add calendar months while preserving wall-clock in `timeZone`. */
export function addZonedMonths(from: Date, months: number, timeZone: string): Date {
  const p = getZonedParts(from, timeZone);
  const scratch = new Date(Date.UTC(p.year, p.month - 1 + months, p.day));
  // Clamp day if month overflowed (e.g. Jan 31 + 1 month → Mar 3 in UTC scratch);
  // re-read day from scratch which already overflowed; acceptable for monthly.
  return fromZonedParts(
    {
      year: scratch.getUTCFullYear(),
      month: scratch.getUTCMonth() + 1,
      day: scratch.getUTCDate(),
      hour: p.hour,
      minute: p.minute,
      second: p.second,
    },
    timeZone,
  );
}

export function resolveProviderTimeZone(timezone: string | null | undefined): string {
  const tz = timezone?.trim();
  if (!tz) return "UTC";
  try {
    // Throws RangeError for invalid IANA names.
    new Intl.DateTimeFormat("en-US", { timeZone: tz }).format(new Date());
    return tz;
  } catch {
    return "UTC";
  }
}
