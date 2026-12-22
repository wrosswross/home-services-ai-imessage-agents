export interface RecurringSlot {
  dayOfWeek: number;
  startTime: string;
  endTime: string;
  isActive: boolean;
}

export interface Override {
  date: string;
  isBlocked: boolean;
  startTime: string | null;
  endTime: string | null;
}

/** A single bookable window within a day, e.g. 09:00–13:00. */
export interface TimeRange {
  startTime: string;
  endTime: string;
}

export type DayState =
  // `ranges` supports split shifts (e.g. 9–1 and 3–8); it always has at least
  // one entry and is sorted by start time with overlaps merged.
  { kind: "available"; ranges: TimeRange[] } | { kind: "blocked" } | { kind: "none" };

const toMinutes = (time: string): number => {
  const [h, m] = time.split(":");
  return (Number(h) || 0) * 60 + (Number(m) || 0);
};

/**
 * Sorts ranges by start time and merges any that overlap or touch, so a day's
 * windows are always clean and non-overlapping. Pure helper, exported for tests.
 */
export function normalizeRanges(ranges: TimeRange[]): TimeRange[] {
  const sorted = [...ranges].sort((a, b) => toMinutes(a.startTime) - toMinutes(b.startTime));
  const merged: TimeRange[] = [];
  for (const range of sorted) {
    const last = merged[merged.length - 1];
    if (last && toMinutes(range.startTime) <= toMinutes(last.endTime)) {
      // Overlapping or adjacent → extend the previous window if needed.
      if (toMinutes(range.endTime) > toMinutes(last.endTime)) {
        last.endTime = range.endTime;
      }
    } else {
      merged.push({ ...range });
    }
  }
  return merged;
}

export function getChipLabel(startTime: string, endTime: string): string {
  const [sh, sm] = startTime.split(":").map(Number);
  const [eh, em] = endTime.split(":").map(Number);
  const startMins = (sh ?? 0) * 60 + (sm ?? 0);
  const endMins = (eh ?? 0) * 60 + (em ?? 0);

  if (startMins <= 8 * 60 && endMins >= 20 * 60) return "all day";
  if (startMins >= 12 * 60) return `after ${format12hr(startTime)}`;
  if (endMins <= 12 * 60) return `before ${format12hr(endTime)}`;
  return `${format12hr(startTime)}–${format12hr(endTime)}`;
}

export function format12hr(time: string): string {
  const [hStr, mStr] = time.split(":");
  const h = Number(hStr);
  const m = Number(mStr);
  const period = h >= 12 ? "PM" : "AM";
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return m === 0 ? `${h12} ${period}` : `${h12}:${String(m).padStart(2, "0")} ${period}`;
}

export function computeWeekStates(
  dates: string[],
  slots: RecurringSlot[],
  overrides: Override[],
): Record<string, DayState> {
  const overrideMap = new Map(overrides.map((o) => [o.date, o]));
  const result: Record<string, DayState> = {};

  for (const date of dates) {
    const override = overrideMap.get(date);
    const dayOfWeek = new Date(`${date}T12:00:00Z`).getUTCDay();

    if (override) {
      if (override.isBlocked) {
        result[date] = { kind: "blocked" };
        continue;
      }
      if (override.startTime && override.endTime) {
        result[date] = {
          kind: "available",
          ranges: [{ startTime: override.startTime, endTime: override.endTime }],
        };
        continue;
      }
    }

    const daySlots = slots.filter((s) => s.dayOfWeek === dayOfWeek && s.isActive);
    if (daySlots.length > 0) {
      result[date] = {
        kind: "available",
        ranges: normalizeRanges(
          daySlots.map((s) => ({ startTime: s.startTime, endTime: s.endTime })),
        ),
      };
    } else {
      result[date] = { kind: "none" };
    }
  }

  return result;
}

export function getMondayOfWeek(date: Date): Date {
  const d = new Date(date);
  const day = d.getUTCDay();
  const diff = day === 0 ? -6 : 1 - day;
  d.setUTCDate(d.getUTCDate() + diff);
  d.setUTCHours(0, 0, 0, 0);
  return d;
}

export function getWeekDates(monday: Date): string[] {
  return Array.from({ length: 7 }, (_, i) => {
    const d = new Date(monday);
    d.setUTCDate(d.getUTCDate() + i);
    return d.toISOString().split("T")[0] as string;
  });
}

/** YYYY-MM-DD for a date in UTC; matches the format `getWeekDates` returns. */
export function toIsoDate(date: Date): string {
  return date.toISOString().split("T")[0] as string;
}

/**
 * Customer-facing booking weeks must never offer days that have already passed.
 * We still anchor each week to its Monday (so weekday columns line up), but for
 * the week that contains `today` we drop every date earlier than today. That
 * fixes the "calendar shows last week" bug: a Monday-anchored current week used
 * to render several already-past, selectable days. Fully-future weeks are
 * returned intact (all seven dates are >= today, so nothing is filtered).
 *
 * ISO `YYYY-MM-DD` strings sort lexicographically the same as by calendar date,
 * so a plain string comparison is a safe, timezone-free way to clamp.
 */
export function getBookableWeekDates(monday: Date, today: Date): string[] {
  const todayIso = toIsoDate(today);
  return getWeekDates(monday).filter((date) => date >= todayIso);
}

const SHORT_DAY = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;

export function shortDayName(date: string): string {
  return SHORT_DAY[new Date(`${date}T12:00:00Z`).getUTCDay()] ?? "";
}
