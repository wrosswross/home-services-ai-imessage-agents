import { describe, expect, it } from "vitest";

import { addCalendarMonthsUtc, nextWeekdayWallClock } from "@/lib/calendar/wall-clock-weekday";

describe("nextWeekdayWallClock", () => {
  it("returns the next Monday 11:00 as a wall-clock UTC instant", () => {
    const now = new Date("2026-09-07T15:00:00.000Z"); // Monday
    const next = nextWeekdayWallClock(1, 11, 0, now);
    expect(next.toISOString()).toBe("2026-09-14T11:00:00.000Z");
  });

  it("keeps today's weekday when the slot is still ahead", () => {
    const now = new Date("2026-09-07T08:00:00.000Z");
    const sameDay = nextWeekdayWallClock(1, 11, 0, now);
    expect(sameDay.toISOString()).toBe("2026-09-07T11:00:00.000Z");
  });
});

describe("addCalendarMonthsUtc", () => {
  it("adds calendar months without a TZ convert", () => {
    const start = new Date("2026-09-14T09:00:00.000Z");
    expect(addCalendarMonthsUtc(start, 6).toISOString()).toBe("2027-03-14T09:00:00.000Z");
  });
});
