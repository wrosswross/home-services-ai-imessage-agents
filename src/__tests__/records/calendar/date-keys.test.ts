import { describe, expect, it } from "vitest";
import {
  addCalendarDays,
  formatCalendarDayLabel,
  toLocalDateKey,
  toWallClockDateKey,
} from "@/records/lib/calendar/date-keys";

describe("toLocalDateKey", () => {
  it("uses local Y/M/D, not UTC components", () => {
    // 22:00 local on July 19; must stay on the 19th even when UTC is the 20th.
    const localEvening = new Date(2026, 6, 19, 22, 0, 0);
    expect(toLocalDateKey(localEvening)).toBe("2026-07-19");
  });

  it("diverges from the wall-clock/UTC key after UTC midnight in western offsets", () => {
    // 02:00 UTC July 20 == evening July 19 in US timezones.
    const instant = new Date(Date.UTC(2026, 6, 20, 2, 0, 0));
    expect(toWallClockDateKey(instant)).toBe("2026-07-20");
    expect(toLocalDateKey(instant)).toBe(
      `${instant.getFullYear()}-${String(instant.getMonth() + 1).padStart(2, "0")}-${String(
        instant.getDate(),
      ).padStart(2, "0")}`,
    );
  });
});

describe("addCalendarDays", () => {
  it("advances a YYYY-MM-DD key by whole days", () => {
    expect(addCalendarDays("2026-07-19", 1)).toBe("2026-07-20");
    expect(addCalendarDays("2026-07-31", 1)).toBe("2026-08-01");
    expect(addCalendarDays("2026-07-19", -1)).toBe("2026-07-18");
  });
});

describe("formatCalendarDayLabel", () => {
  it("formats the calendar key without shifting the day", () => {
    expect(formatCalendarDayLabel("2026-07-19")).toBe("July 19");
  });
});
