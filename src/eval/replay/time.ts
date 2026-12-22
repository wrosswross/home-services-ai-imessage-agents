// Provider wall-clock times ("2026-11-10T21:40" in the scenario's zone) to
// instants and back, without a date library.

/** Offset of `tz` from UTC at `utcMs`, in minutes. */
function tzOffsetMinutes(tz: string, utcMs: number): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: tz,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).formatToParts(new Date(utcMs));
  const get = (t: string) => Number(parts.find((p) => p.type === t)!.value);
  const asUtc = Date.UTC(get("year"), get("month") - 1, get("day"), get("hour"), get("minute"), get("second"));
  return Math.round((asUtc - utcMs) / 60_000);
}

/** "2026-11-10T21:40" in `tz` as a real instant. */
export function localToInstant(local: string, tz: string): Date {
  const naive = Date.parse(`${local}:00Z`);
  // Two passes settle the offset across a daylight-saving change.
  let guess = naive - tzOffsetMinutes(tz, naive) * 60_000;
  guess = naive - tzOffsetMinutes(tz, guess) * 60_000;
  return new Date(guess);
}

/** Booking columns keep the provider's wall-clock digits in UTC. */
export function localToWallClock(local: string): Date {
  return new Date(`${local}:00Z`);
}

/** The instant as the provider's wall clock, "YYYY-MM-DDTHH:mm". */
export function instantToLocal(at: Date, tz: string): string {
  return new Date(at.getTime() + tzOffsetMinutes(tz, at.getTime()) * 60_000).toISOString().slice(0, 16);
}
