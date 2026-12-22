import { describe, it, expect } from "vitest";

import type { AvailabilitySlot, BookingRow } from "@/lib/provider/provider-data";
import {
  findOpenSlotsOnDay,
  hasWorkingHoursOnDay,
  localDateTimeToIso,
} from "@/lib/scheduling/find-open-slots";
import { instantToWallClock } from "@/lib/scheduling/wall-clock";

const TZ = "America/New_York";

const SATURDAY_HOURS: AvailabilitySlot[] = [
  {
    dayOfWeek: 6,
    startTime: "09:00",
    endTime: "17:00",
    isActive: true,
    bufferMinutes: 15,
  },
];

function booking(id: string, startIso: string, durationMin: number): BookingRow {
  return {
    id,
    status: "accepted",
    // Stored the way the database keeps job times: wall-clock digits in a
    // UTC field (a 3:00 PM Eastern job is 15:00Z). See wall-clock.ts.
    scheduledAt: instantToWallClock(startIso, "America/New_York"),
    estimatedDurationMin: durationMin,
    customerFirstName: "Alex",
    customerLastName: null,
    customerPhone: null,
    addressLine1: "123 Main",
    city: "Atlanta",
    state: "GA",
    zip: "30301",
    quotedAmountCents: null,
    serviceCategoryName: null,
  };
}

describe("findOpenSlotsOnDay", () => {
  it("returns open slots on a Saturday with no bookings", () => {
    const slots = findOpenSlotsOnDay(
      "2026-06-13",
      SATURDAY_HOURS,
      [],
      TZ,
      60,
      3,
    );

    expect(slots.length).toBe(3);
    expect(slots[0]?.label).toMatch(/9.*am/i);
  });

  it("skips slots that overlap existing bookings", () => {
    const busyStart = localDateTimeToIso("2026-06-13", "11:00", TZ);
    const slots = findOpenSlotsOnDay(
      "2026-06-13",
      SATURDAY_HOURS,
      [booking("b1", busyStart, 60)],
      TZ,
      60,
      5,
    );

    const labels = slots.map((s) => s.label.toLowerCase());
    expect(labels.some((l) => l.includes("11"))).toBe(false);
  });
});

// Lets callers say "outside your saved hours" instead of the ambiguous "no open
// slots", which a provider who does work that day reads as a calendar error.
describe("hasWorkingHoursOnDay", () => {
  it("is true on a day with an active window", () => {
    expect(hasWorkingHoursOnDay("2026-06-13", SATURDAY_HOURS, TZ)).toBe(true);
  });

  it("is false on a weekday with no saved hours", () => {
    expect(hasWorkingHoursOnDay("2026-06-12", SATURDAY_HOURS, TZ)).toBe(false);
  });

  it("is false when the only window for that day is inactive", () => {
    const inactive = [{ ...SATURDAY_HOURS[0]!, isActive: false }];
    expect(hasWorkingHoursOnDay("2026-06-13", inactive, TZ)).toBe(false);
  });
});
