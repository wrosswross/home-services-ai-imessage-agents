import { describe, expect, it } from "vitest";

import { buildClosedDayGuidance } from "@/lib/tools/homeowner/check-scheduling-availability";

const DAY = "Friday, September 18";

describe("buildClosedDayGuidance", () => {
  it("routes an out-of-hours day to the provider instead of bouncing the customer", () => {
    const guidance = buildClosedDayGuidance({
      providerPresent: true,
      outsideHours: true,
      dayLabel: DAY,
      approvedTimeLabel: null,
    });

    expect(guidance).toContain("outside the saved working hours");
    expect(guidance).toContain("can override");
    expect(guidance).not.toContain("ask the customer for another preference");
    expect(guidance).toContain("do NOT claim a calendar error");
  });

  it("says a full day is full, not out of hours", () => {
    const guidance = buildClosedDayGuidance({
      providerPresent: true,
      outsideHours: false,
      dayLabel: DAY,
      approvedTimeLabel: null,
    });

    expect(guidance).toContain("already full");
    expect(guidance).not.toContain("outside the saved working hours");
  });

  it("stops the re-ask once the provider approved a time on that day", () => {
    const guidance = buildClosedDayGuidance({
      providerPresent: true,
      outsideHours: true,
      dayLabel: DAY,
      approvedTimeLabel: "Friday, September 18 at 1:00 PM",
    });

    expect(guidance).toContain("already approved");
    expect(guidance).toContain("send_calendar_invite");
    expect(guidance).toContain("Do NOT ask the provider to confirm this time again");
  });

  it("falls back to offering another day when the provider is not in the room", () => {
    const guidance = buildClosedDayGuidance({
      providerPresent: false,
      outsideHours: true,
      dayLabel: DAY,
      approvedTimeLabel: null,
    });

    expect(guidance).toContain("ask the customer for another preference");
    expect(guidance).not.toContain("can override");
  });
});
