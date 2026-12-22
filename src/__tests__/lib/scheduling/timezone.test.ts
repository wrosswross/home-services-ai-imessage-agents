import { describe, it, expect } from "vitest";

import {
  buildSchedulingClockBlock,
  endOfDayInTimezone,
  formatBookingSlotLabel,
  formatBookingWallClock,
  formatInProviderTz,
  formatSchedulingClock,
  startOfDayInTimezone,
} from "@/lib/scheduling/timezone";

describe("formatBookingWallClock", () => {
  it("reads the stored UTC clock, not America/New_York", () => {
    const slot = new Date("2026-09-05T14:30:00.000Z");
    expect(formatBookingWallClock(slot)).toBe("2:30pm");
    expect(formatInProviderTz(slot, "America/New_York")).toBe("10:30am");
  });
});

describe("formatBookingSlotLabel", () => {
  const slot = new Date("2026-09-05T14:30:00.000Z");

  it("keeps 2:30pm in every US zone and only changes the tag", () => {
    expect(formatBookingSlotLabel(slot, "America/New_York")).toBe("2:30pm ET");
    expect(formatBookingSlotLabel(slot, "America/Chicago")).toBe("2:30pm CT");
    expect(formatBookingSlotLabel(slot, "America/Denver")).toBe("2:30pm MT");
    expect(formatBookingSlotLabel(slot, "America/Los_Angeles")).toBe("2:30pm PT");
    expect(formatInProviderTz(slot, "America/Chicago")).toBe("9:30am");
    expect(formatInProviderTz(slot, "America/Denver")).toBe("8:30am");
    expect(formatInProviderTz(slot, "America/Los_Angeles")).toBe("7:30am");
  });
});

describe("scheduling clock", () => {
  it("formats a clock line with timezone", () => {
    const clock = formatSchedulingClock(
      new Date("2026-05-31T16:00:00.000Z"),
      "America/New_York",
    );
    expect(clock).toContain("2026-05-31");
    expect(clock).toContain("America/New_York");
  });

  it("builds the agent clock block", () => {
    const block = buildSchedulingClockBlock(
      new Date("2026-05-31T16:00:00.000Z"),
      "America/New_York",
    );
    expect(block).toContain("## Clock (authoritative for scheduling)");
    expect(block).toContain("Never invent a year");
  });
});

// The daily brief once omitted a job rescheduled onto "today". Root cause:
// digest/schedule day windows used setUTCHours(0,0,0,0), the UTC day, instead
// of the provider's own calendar day. These pin the corrected boundary math.
describe("startOfDayInTimezone / endOfDayInTimezone", () => {
  it("returns the UTC-day boundary for a UTC timezone (sanity check)", () => {
    const noon = new Date("2026-07-16T12:00:00.000Z");
    expect(startOfDayInTimezone(noon, "UTC").toISOString()).toBe(
      "2026-07-16T00:00:00.000Z",
    );
    expect(endOfDayInTimezone(noon, "UTC").toISOString()).toBe(
      "2026-07-17T00:00:00.000Z",
    );
  });

  it("returns the LOCAL-day boundary for a provider west of UTC, not the UTC day", () => {
    // 5am PDT on July 16 is 12:00 UTC; same UTC calendar day (16th), easy case.
    const earlyLocal = new Date("2026-07-16T12:00:00.000Z");
    expect(startOfDayInTimezone(earlyLocal, "America/Los_Angeles").toISOString()).toBe(
      "2026-07-16T07:00:00.000Z", // midnight PDT (UTC-7) on the 16th
    );
    expect(endOfDayInTimezone(earlyLocal, "America/Los_Angeles").toISOString()).toBe(
      "2026-07-17T07:00:00.000Z", // midnight PDT on the 17th
    );
  });

  it("a job at 9pm PDT 'today' falls inside today's window even though its UTC instant is tomorrow", () => {
    // Anchor "now" to mid-afternoon PDT on July 16 so the provider's calendar
    // day is unambiguous.
    const now = new Date("2026-07-16T20:00:00.000Z"); // 1pm PDT July 16
    const dayStart = startOfDayInTimezone(now, "America/Los_Angeles");
    const dayEnd = endOfDayInTimezone(now, "America/Los_Angeles");

    // 9pm PDT July 16 == 04:00 UTC July 17; a different UTC calendar date,
    // which is exactly the case the naive setUTCHours(0,0,0,0) window dropped.
    const rescheduledJob = new Date("2026-07-17T04:00:00.000Z");

    expect(rescheduledJob.getTime()).toBeGreaterThanOrEqual(dayStart.getTime());
    expect(rescheduledJob.getTime()).toBeLessThan(dayEnd.getTime());

    // And it must NOT fall inside the PREVIOUS day's window (July 15 local).
    const previousDayNow = new Date("2026-07-15T20:00:00.000Z");
    const prevDayStart = startOfDayInTimezone(previousDayNow, "America/Los_Angeles");
    const prevDayEnd = endOfDayInTimezone(previousDayNow, "America/Los_Angeles");
    expect(
      rescheduledJob.getTime() >= prevDayStart.getTime() &&
        rescheduledJob.getTime() < prevDayEnd.getTime(),
    ).toBe(false);
  });

  it("handles a timezone east of UTC (offset does not just subtract)", () => {
    // Kyiv is UTC+3 in summer (EEST). Midnight local on July 16 is 21:00 UTC
    // on the 15th.
    const now = new Date("2026-07-16T10:00:00.000Z");
    expect(startOfDayInTimezone(now, "Europe/Kyiv").toISOString()).toBe(
      "2026-07-15T21:00:00.000Z",
    );
  });

  it("end is always exactly 24h after start (no DST double-count in these fixtures)", () => {
    const now = new Date("2026-07-16T18:00:00.000Z");
    const start = startOfDayInTimezone(now, "America/Chicago");
    const end = endOfDayInTimezone(now, "America/Chicago");
    expect(end.getTime() - start.getTime()).toBe(24 * 60 * 60 * 1000);
  });
});
