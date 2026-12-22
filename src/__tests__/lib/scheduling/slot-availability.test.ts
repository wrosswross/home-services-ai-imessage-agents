import { describe, it, expect } from "vitest";

import type { AvailabilitySlot, BookingRow } from "@/lib/provider/provider-data";
import { checkSlotAvailability } from "@/lib/scheduling/slot-availability";
import { instantToWallClock } from "@/lib/scheduling/wall-clock";

const TZ = "America/New_York";

const WEEKDAY_HOURS: AvailabilitySlot[] = [
  {
    dayOfWeek: 4,
    startTime: "09:00",
    endTime: "17:00",
    isActive: true,
    bufferMinutes: 15,
  },
];

function booking(
  id: string,
  startIso: string,
  durationMin: number,
  firstName: string,
): BookingRow {
  return {
    id,
    status: "accepted",
    // Stored the way the database keeps job times: wall-clock digits in a
    // UTC field (a 3:00 PM Eastern job is 15:00Z). See wall-clock.ts.
    scheduledAt: instantToWallClock(startIso, "America/New_York"),
    estimatedDurationMin: durationMin,
    customerFirstName: firstName,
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

describe("checkSlotAvailability", () => {
  it("returns ok for an open slot inside working hours", () => {
    const result = checkSlotAvailability(
      { startIso: "2026-06-04T14:00:00-04:00", durationMinutes: 30 },
      WEEKDAY_HOURS,
      [],
      TZ,
    );
    expect(result).toEqual({ status: "ok" });
  });

  it("returns outside_hours before the window opens", () => {
    const result = checkSlotAvailability(
      { startIso: "2026-06-04T08:00:00-04:00", durationMinutes: 30 },
      WEEKDAY_HOURS,
      [],
      TZ,
    );
    expect(result.status).toBe("outside_hours");
  });

  it("returns outside_hours after the window closes", () => {
    const result = checkSlotAvailability(
      { startIso: "2026-06-04T20:00:00-04:00", durationMinutes: 30 },
      WEEKDAY_HOURS,
      [],
      TZ,
    );
    expect(result.status).toBe("outside_hours");
  });

  it("returns conflict when overlapping another booking", () => {
    const bookings = [
      booking("b1", "2026-06-04T15:00:00-04:00", 45, "Jordan"),
    ];
    const result = checkSlotAvailability(
      { startIso: "2026-06-04T15:30:00-04:00", durationMinutes: 30 },
      WEEKDAY_HOURS,
      bookings,
      TZ,
    );
    expect(result.status).toBe("conflict");
    if (result.status === "conflict") {
      expect(result.reason).toContain("Jordan");
    }
  });

  it("returns conflict when buffer gap is violated", () => {
    const bookings = [
      booking("b1", "2026-06-04T14:00:00-04:00", 60, "Jordan"),
    ];
    const result = checkSlotAvailability(
      { startIso: "2026-06-04T15:00:00-04:00", durationMinutes: 30 },
      WEEKDAY_HOURS,
      bookings,
      TZ,
    );
    expect(result.status).toBe("conflict");
    if (result.status === "conflict") {
      expect(result.reason).toContain("buffer");
    }
  });
});

describe("checkSlotAvailability with stored wall-clock jobs", () => {
  const job = (wall: string, tzFirstName: string): BookingRow => ({
    ...booking("w1", "2026-06-04T12:00:00-04:00", 60, tzFirstName),
    // Exactly as the database stores it: the clock face in a UTC field.
    scheduledAt: new Date(wall),
  });

  it("blocks the job's real time for an Eastern owner, not 4 hours earlier", () => {
    const nine = job("2026-06-04T09:00:00Z", "Dana");
    // 9:00 AM Eastern is taken by Dana's job.
    expect(
      checkSlotAvailability(
        { startIso: "2026-06-04T09:00:00-04:00", durationMinutes: 60 },
        WEEKDAY_HOURS,
        [nine],
        TZ,
      ),
    ).toMatchObject({ status: "conflict", reason: expect.stringContaining("Dana 9:00 AM") });
    // 1:00 PM is open; the old comparison didn't see a 9 AM job here, but it
    // did block the wrong hours.
    expect(
      checkSlotAvailability(
        { startIso: "2026-06-04T13:00:00-04:00", durationMinutes: 60 },
        WEEKDAY_HOURS,
        [nine],
        TZ,
      ).status,
    ).toBe("ok");
  });

  it("works the same for a Pacific owner", () => {
    const pacificHours: AvailabilitySlot[] = [{ ...WEEKDAY_HOURS[0]! }];
    const two = job("2026-06-04T14:00:00Z", "Lee");
    const result = checkSlotAvailability(
      { startIso: "2026-06-04T14:00:00-07:00", durationMinutes: 60 },
      pacificHours,
      [two],
      "America/Los_Angeles",
    );
    expect(result).toMatchObject({ status: "conflict", reason: expect.stringContaining("Lee 2:00 PM") });
    expect(
      checkSlotAvailability(
        { startIso: "2026-06-04T10:00:00-07:00", durationMinutes: 60 },
        pacificHours,
        [two],
        "America/Los_Angeles",
      ).status,
    ).toBe("ok");
  });
});
