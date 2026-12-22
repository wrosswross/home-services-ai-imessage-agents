import { describe, expect, it } from "vitest";

import { isInQuietHours, readQuietHoursWindow } from "@/lib/messaging/quiet-hours";

describe("isInQuietHours", () => {
  it("treats a same-day window as [start, end) in the stored timezone", () => {
    const inside = isInQuietHours(
      new Date("2026-01-15T12:00:00.000Z"),
      "09:00",
      "17:00",
      "UTC",
    );
    expect(inside.inQuiet).toBe(true);
    expect(inside.resumesAt.toISOString()).toBe("2026-01-15T17:00:00.000Z");

    const outside = isInQuietHours(
      new Date("2026-01-15T18:00:00.000Z"),
      "09:00",
      "17:00",
      "UTC",
    );
    expect(outside.inQuiet).toBe(false);
  });

  it("handles a window that crosses midnight", () => {
    const late = isInQuietHours(
      new Date("2026-01-15T22:30:00.000Z"),
      "21:00",
      "07:00",
      "UTC",
    );
    expect(late.inQuiet).toBe(true);
    expect(late.resumesAt.toISOString()).toBe("2026-01-16T07:00:00.000Z");

    const early = isInQuietHours(
      new Date("2026-01-16T02:00:00.000Z"),
      "21:00",
      "07:00",
      "UTC",
    );
    expect(early.inQuiet).toBe(true);
    expect(early.resumesAt.toISOString()).toBe("2026-01-16T07:00:00.000Z");

    const afternoon = isInQuietHours(
      new Date("2026-01-16T15:00:00.000Z"),
      "21:00",
      "07:00",
      "UTC",
    );
    expect(afternoon.inQuiet).toBe(false);
  });

  it("uses a non-UTC timezone, including overnight", () => {
    // 22:30 EST on 14 Jan (UTC-5).
    const result = isInQuietHours(
      new Date("2026-01-15T03:30:00.000Z"),
      "21:00",
      "07:00",
      "America/New_York",
    );
    expect(result.inQuiet).toBe(true);
    expect(result.resumesAt.toISOString()).toBe("2026-01-15T12:00:00.000Z");
  });

  it("uses Pacific Daylight Time, not UTC", () => {
    // 23:30 PDT on 14 Jun (UTC-7).
    const result = isInQuietHours(
      new Date("2026-06-15T06:30:00.000Z"),
      "22:00",
      "08:00",
      "America/Los_Angeles",
    );
    expect(result.inQuiet).toBe(true);
    expect(result.resumesAt.toISOString()).toBe("2026-06-15T15:00:00.000Z");
  });

  it("treats midnight as hour 0, not 24, in a 00:00 start window", () => {
    // Midnight EST.
    const result = isInQuietHours(
      new Date("2026-01-15T05:00:00.000Z"),
      "00:00",
      "08:00",
      "America/New_York",
    );
    expect(result.inQuiet).toBe(true);
    expect(result.resumesAt.toISOString()).toBe("2026-01-15T13:00:00.000Z");
  });

  it("fails open when the timezone is invalid", () => {
    const result = isInQuietHours(
      new Date("2026-01-15T03:00:00.000Z"),
      "21:00",
      "07:00",
      "Not/A_Zone",
    );
    expect(result.inQuiet).toBe(false);
  });
});

describe("readQuietHoursWindow", () => {
  it("requires start, end, and timezone together", () => {
    expect(
      readQuietHoursWindow({
        quietHoursStart: "21:00",
        quietHoursEnd: "07:00",
        quietHoursTimezone: "America/New_York",
      }),
    ).toEqual({
      start: "21:00",
      end: "07:00",
      timezone: "America/New_York",
    });
    expect(
      readQuietHoursWindow({
        quietHoursStart: "21:00",
        quietHoursEnd: "07:00",
        quietHoursTimezone: null,
      }),
    ).toBeNull();
  });
});
