// Find open appointment slots on a calendar day using recurring availability and bookings.

import type { AvailabilitySlot, BookingRow } from "@/lib/provider/provider-data";
import { checkSlotAvailability } from "@/lib/scheduling/slot-availability";
import { getZonedParts } from "@/lib/scheduling/timezone";

export type OpenSlot = {
  startIso: string;
  label: string;
};

function parseHHMM(hhmm: string): number {
  const [h, m] = hhmm.split(":").map(Number);
  return (h ?? 0) * 60 + (m ?? 0);
}

function formatSlotLabel(date: Date, timezone: string): string {
  return new Intl.DateTimeFormat("en-US", {
    timeZone: timezone,
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
  }).format(date);
}

/** Convert YYYY-MM-DD + HH:mm wall clock in timezone to an ISO instant string. */
export function localDateTimeToIso(
  dateIso: string,
  hhmm: string,
  timezone: string,
): string {
  const [year, month, day] = dateIso.split("-").map(Number);
  const [hour, minute] = hhmm.split(":").map(Number);

  let utcMs = Date.UTC(year, month - 1, day, hour, minute, 0);
  for (let i = 0; i < 8; i++) {
    const parts = getZonedParts(new Date(utcMs), timezone);
    if (
      parts.year === year &&
      parts.month === month &&
      parts.day === day &&
      parts.hour === hour &&
      parts.minute === minute
    ) {
      break;
    }
    const deltaMin =
      (hour - parts.hour) * 60 +
      (minute - parts.minute) +
      (day - parts.day) * 24 * 60;
    utcMs += deltaMin * 60_000;
  }

  return new Date(utcMs).toISOString();
}

/**
 * True when the provider has any active availability window on this weekday.
 * Lets callers say "that day is outside your saved hours" instead of the
 * ambiguous "no open slots", which reads to a provider like a calendar error.
 */
export function hasWorkingHoursOnDay(
  dateIso: string,
  availability: AvailabilitySlot[],
  timezone: string,
): boolean {
  const anchor = localDateTimeToIso(dateIso, "12:00", timezone);
  const dayOfWeek = getZonedParts(new Date(anchor), timezone).dayOfWeek;
  return availability.some((w) => w.isActive && w.dayOfWeek === dayOfWeek);
}

/**
 * Return up to `maxSlots` open start times on a calendar day (YYYY-MM-DD in provider tz).
 * Candidates are every 30 minutes inside active availability windows.
 */
export function findOpenSlotsOnDay(
  dateIso: string,
  availability: AvailabilitySlot[],
  bookings: BookingRow[],
  timezone: string,
  durationMinutes: number,
  maxSlots = 3,
): OpenSlot[] {
  const anchor = localDateTimeToIso(dateIso, "12:00", timezone);
  const dayOfWeek = getZonedParts(new Date(anchor), timezone).dayOfWeek;

  const dayWindows = availability.filter((w) => w.isActive && w.dayOfWeek === dayOfWeek);
  if (dayWindows.length === 0) return [];

  const slots: OpenSlot[] = [];
  const stepMinutes = 30;

  for (const window of dayWindows) {
    const startMin = parseHHMM(window.startTime);
    const endMin = parseHHMM(window.endTime);

    for (let cursor = startMin; cursor + durationMinutes <= endMin; cursor += stepMinutes) {
      const hh = String(Math.floor(cursor / 60)).padStart(2, "0");
      const mm = String(cursor % 60).padStart(2, "0");
      const hhmm = `${hh}:${mm}`;
      const startIso = localDateTimeToIso(dateIso, hhmm, timezone);

      const check = checkSlotAvailability(
        { startIso, durationMinutes },
        availability,
        bookings,
        timezone,
      );

      if (check.status !== "ok") continue;

      const startDate = new Date(startIso);
      slots.push({
        startIso,
        label: formatSlotLabel(startDate, timezone),
      });

      if (slots.length >= maxSlots) return slots;
    }
  }

  return slots;
}

export function formatDayLabel(dateIso: string, timezone: string): string {
  const anchor = localDateTimeToIso(dateIso, "12:00", timezone);
  return new Intl.DateTimeFormat("en-US", {
    timeZone: timezone,
    weekday: "long",
    month: "long",
    day: "numeric",
  }).format(new Date(anchor));
}
