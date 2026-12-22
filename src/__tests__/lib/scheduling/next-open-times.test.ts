import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/prisma", () => ({ prisma: {} }));

import type { AvailabilitySlot, BookingRow } from "@/lib/provider/provider-data";
import { pickNextOpenTimes } from "@/lib/scheduling/next-open-times";

const TZ = "America/New_York";

// Weekdays 9:00 to 17:00 (dayOfWeek 1..5 = Mon..Fri).
const WEEKDAYS: AvailabilitySlot[] = [1, 2, 3, 4, 5].map((dayOfWeek) => ({
  dayOfWeek,
  startTime: "09:00",
  endTime: "17:00",
  isActive: true,
  bufferMinutes: 15,
}));

function booking(id: string, wallClockIso: string, minutes = 120): BookingRow {
  return {
    id,
    status: "confirmed",
    // Stored bookings are wall-clock digits: 9:00 AM local is 09:00Z.
    scheduledAt: new Date(wallClockIso),
    estimatedDurationMin: minutes,
    customerFirstName: "Pat",
    customerLastName: null,
  } as BookingRow;
}

describe("pickNextOpenTimes", () => {
  it("starts tomorrow and offers the first open slot on two different days", () => {
    // Saturday Oct 24 2026, 2:34 PM Eastern.
    const now = new Date("2026-10-24T18:34:00Z");
    const times = pickNextOpenTimes({ now, timezone: TZ, availability: WEEKDAYS, bookings: [] });
    // Sunday is closed, so Monday and Tuesday at 9 AM.
    expect(times.map((t) => t.label)).toEqual(["Monday at 9 AM", "Tuesday at 9 AM"]);
    expect(times[0]!.startIso).toBe("2026-10-26T13:00:00.000Z");
  });

  it("calls the next day 'tomorrow'", () => {
    // Wednesday Oct 21 2026, 10 AM Eastern.
    const now = new Date("2026-10-21T14:00:00Z");
    const times = pickNextOpenTimes({ now, timezone: TZ, availability: WEEKDAYS, bookings: [] });
    expect(times.map((t) => t.label)).toEqual(["tomorrow at 9 AM", "Friday at 9 AM"]);
  });

  it("skips past booked time, including the buffer", () => {
    const now = new Date("2026-10-21T14:00:00Z");
    const times = pickNextOpenTimes({
      now,
      timezone: TZ,
      availability: WEEKDAYS,
      // Thursday 9:00 to 11:00 is taken; the 15 min buffer rules out 11:00,
      // so the first half-hour slot is 11:30.
      bookings: [booking("b1", "2026-10-22T09:00:00Z")],
    });
    expect(times[0]!.label).toBe("tomorrow at 11:30 AM");
  });

  it("returns nothing when the provider has no saved hours", () => {
    const times = pickNextOpenTimes({
      now: new Date("2026-10-21T14:00:00Z"),
      timezone: TZ,
      availability: [],
      bookings: [],
    });
    expect(times).toEqual([]);
  });
});
