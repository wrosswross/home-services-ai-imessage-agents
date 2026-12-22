import { describe, expect, it } from "vitest";

import {
  WALL_CLOCK_FALLBACK_TIMEZONE,
  instantToWallClock,
  isSameWallClockDay,
  resolveWallClockTimezone,
  wallClockDateAt,
  wallClockDayWindow,
  wallClockToInstant,
  wallClockTodayWindow,
} from "@/lib/scheduling/wall-clock";

const iso = (d: Date) => d.toISOString();

describe("wallClockToInstant", () => {
  it("converts a 9:00 AM EDT slot to 13:00Z (the 2026-10-01 bug)", () => {
    expect(
      iso(wallClockToInstant("2026-10-02T09:00:00.000Z", "America/New_York")),
    ).toBe("2026-10-02T13:00:00.000Z");
  });

  it("converts a 9:00 AM EST slot to 14:00Z", () => {
    expect(
      iso(wallClockToInstant("2026-12-15T09:00:00.000Z", "America/New_York")),
    ).toBe("2026-12-15T14:00:00.000Z");
  });

  it("converts a 9:00 AM PDT slot to 16:00Z", () => {
    expect(
      iso(wallClockToInstant("2026-07-10T09:00:00.000Z", "America/Los_Angeles")),
    ).toBe("2026-07-10T16:00:00.000Z");
  });

  it("converts a 9:00 AM PST slot to 17:00Z", () => {
    expect(
      iso(wallClockToInstant("2026-01-10T09:00:00.000Z", "America/Los_Angeles")),
    ).toBe("2026-01-10T17:00:00.000Z");
  });

  it("rolls into the next UTC day for a late evening slot", () => {
    expect(
      iso(wallClockToInstant("2026-10-02T22:30:00.000Z", "America/New_York")),
    ).toBe("2026-10-03T02:30:00.000Z");
  });

  it("uses the right offset on each side of the fall-back transition", () => {
    // Nov 1, 2026: New York falls back at 2:00 AM EDT.
    expect(
      iso(wallClockToInstant("2026-10-31T09:00:00.000Z", "America/New_York")),
    ).toBe("2026-10-31T13:00:00.000Z");
    expect(
      iso(wallClockToInstant("2026-11-01T09:00:00.000Z", "America/New_York")),
    ).toBe("2026-11-01T14:00:00.000Z");
  });

  it("picks the first (daylight) occurrence of an ambiguous fall-back time", () => {
    expect(
      iso(wallClockToInstant("2026-11-01T01:30:00.000Z", "America/New_York")),
    ).toBe("2026-11-01T05:30:00.000Z");
  });

  it("moves a nonexistent spring-forward time past the gap", () => {
    // Mar 8, 2026: 2:00 AM EST jumps to 3:00 AM EDT. 2:30 AM -> 3:30 AM EDT.
    expect(
      iso(wallClockToInstant("2026-03-08T02:30:00.000Z", "America/New_York")),
    ).toBe("2026-03-08T07:30:00.000Z");
    // Same day, after the jump, is plain EDT.
    expect(
      iso(wallClockToInstant("2026-03-08T09:00:00.000Z", "America/New_York")),
    ).toBe("2026-03-08T13:00:00.000Z");
  });

  it("falls back to America/New_York for a missing or invalid zone", () => {
    expect(resolveWallClockTimezone(null)).toBe(WALL_CLOCK_FALLBACK_TIMEZONE);
    expect(resolveWallClockTimezone("Not/AZone")).toBe(
      WALL_CLOCK_FALLBACK_TIMEZONE,
    );
    expect(
      iso(wallClockToInstant("2026-10-02T09:00:00.000Z", "Not/AZone")),
    ).toBe("2026-10-02T13:00:00.000Z");
  });

  it("returns an invalid date for invalid input", () => {
    expect(
      Number.isNaN(wallClockToInstant("nope", "America/New_York").getTime()),
    ).toBe(true);
  });
});

describe("instantToWallClock", () => {
  it("is the inverse of wallClockToInstant", () => {
    for (const [wall, tz] of [
      ["2026-10-02T09:00:00.000Z", "America/New_York"],
      ["2026-12-15T09:00:00.000Z", "America/New_York"],
      ["2026-07-10T09:00:00.000Z", "America/Los_Angeles"],
      ["2026-11-01T09:00:00.000Z", "America/Chicago"],
    ] as const) {
      expect(iso(instantToWallClock(wallClockToInstant(wall, tz), tz))).toBe(
        wall,
      );
    }
  });

  it("maps a real instant to the provider's local clock face", () => {
    expect(
      iso(instantToWallClock("2026-10-01T13:00:00.000Z", "America/New_York")),
    ).toBe("2026-10-01T09:00:00.000Z");
  });
});

describe("isSameWallClockDay", () => {
  it("compares stored calendar days without zone shifting", () => {
    expect(
      isSameWallClockDay("2026-10-02T00:30:00.000Z", "2026-10-02T23:00:00.000Z"),
    ).toBe(true);
    expect(
      isSameWallClockDay("2026-10-02T23:00:00.000Z", "2026-10-03T00:30:00.000Z"),
    ).toBe(false);
  });
});

describe("wall-clock day windows", () => {
  it("windows a date as its 00:00Z to the next 00:00Z", () => {
    const w = wallClockDayWindow("2026-10-23");
    expect(iso(w.dayStart)).toBe("2026-10-23T00:00:00.000Z");
    expect(iso(w.dayEnd)).toBe("2026-10-24T00:00:00.000Z");
  });

  it("puts a 6am Pacific job (06:00Z) inside today's window", () => {
    // 5am PDT Fri Oct 23.
    const w = wallClockTodayWindow(new Date("2026-10-23T12:00:00.000Z"), "America/Los_Angeles");
    const slot = new Date("2026-10-23T06:00:00.000Z").getTime();
    expect(w.date).toBe("2026-10-23");
    expect(slot >= w.dayStart.getTime() && slot < w.dayEnd.getTime()).toBe(true);
  });

  it("keeps 11:30pm Friday Pacific on Friday", () => {
    expect(wallClockDateAt(new Date("2026-10-24T06:30:00.000Z"), "America/Los_Angeles")).toBe(
      "2026-10-23",
    );
  });

  it("matches the Eastern calendar date", () => {
    expect(wallClockDateAt(new Date("2026-10-24T03:30:00.000Z"), "America/New_York")).toBe(
      "2026-10-23",
    );
    expect(wallClockDateAt(new Date("2026-10-24T04:30:00.000Z"), "America/New_York")).toBe(
      "2026-10-24",
    );
  });

  it("stays 24h on a DST change day", () => {
    const w = wallClockDayWindow("2026-11-01");
    expect(w.dayEnd.getTime() - w.dayStart.getTime()).toBe(24 * 60 * 60 * 1000);
  });
});

// The same answers as Village's wallClockToProviderInstant
// (village src/lib/calendar/wall-clock.ts), so a booking time means the same
// moment on both sides.
describe("parity with Village wallClockToProviderInstant", () => {
  it("a 7:00 AM New York job is 11:00Z in July and 12:00Z in December", () => {
    expect(wallClockToInstant("2026-07-27T07:00:00.000Z", "America/New_York").toISOString()).toBe(
      "2026-07-27T11:00:00.000Z",
    );
    expect(wallClockToInstant("2026-12-14T07:00:00.000Z", "America/New_York").toISOString()).toBe(
      "2026-12-14T12:00:00.000Z",
    );
  });

  it("its 30-minute reminder is 6:30 AM local in both seasons, never hours early", () => {
    const july = wallClockToInstant("2026-07-27T07:00:00.000Z", "America/New_York").getTime() - 30 * 60_000;
    const dec = wallClockToInstant("2026-12-14T07:00:00.000Z", "America/New_York").getTime() - 30 * 60_000;
    expect(instantToWallClock(new Date(july), "America/New_York").toISOString()).toBe("2026-07-27T06:30:00.000Z");
    expect(instantToWallClock(new Date(dec), "America/New_York").toISOString()).toBe("2026-12-14T06:30:00.000Z");
  });

  it("round-trips the provider's clock face", () => {
    for (const tz of ["America/New_York", "America/Chicago", "America/Los_Angeles", "America/Phoenix"]) {
      const wall = "2026-11-11T10:00:00.000Z";
      expect(instantToWallClock(wallClockToInstant(wall, tz), tz).toISOString()).toBe(wall);
    }
  });
});
