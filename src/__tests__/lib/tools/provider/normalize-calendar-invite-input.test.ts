import { describe, it, expect } from "vitest";

import {
  buildDefaultCalendarTitle,
  normalizeCalendarInviteInput,
  normalizeDurationMinutes,
} from "@/lib/tools/provider/normalize-calendar-invite-input";

describe("normalize-calendar-invite-input", () => {
  const anchor = new Date("2026-07-14T12:00:00-04:00");

  it("defaults durationMinutes to 60 when omitted", () => {
    const result = normalizeCalendarInviteInput(
      {
        title: "Bryce Tran <> Avery's Home Services",
        startIso: "2026-07-15T16:00:00-04:00",
        attendeeEmails: ["bryce@example.com"],
      },
      anchor,
      "America/New_York",
    );

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.durationMinutes).toBe(60);
    expect(result.value.durationWasDefaulted).toBe(true);
  });

  it("preserves an explicit duration", () => {
    const result = normalizeCalendarInviteInput(
      {
        title: "Visit",
        startIso: "2026-07-15T16:00:00-04:00",
        durationMinutes: 90,
        attendeeEmails: ["bryce@example.com"],
      },
      anchor,
      "America/New_York",
    );

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.durationMinutes).toBe(90);
    expect(result.value.durationWasDefaulted).toBe(false);
  });

  it("buildDefaultCalendarTitle matches subject style", () => {
    expect(buildDefaultCalendarTitle("Bryce Tran", "Avery's Home Services")).toBe(
      "Bryce Tran <> Avery's Home Services",
    );
    expect(buildDefaultCalendarTitle(null, null)).toBe("Customer <> Service visit");
  });

  it("normalizeDurationMinutes returns NaN without default, 60 with default", () => {
    expect(normalizeDurationMinutes({})).toBeNaN();
    expect(normalizeDurationMinutes({}, { defaultMinutes: 60 })).toBe(60);
  });
});
