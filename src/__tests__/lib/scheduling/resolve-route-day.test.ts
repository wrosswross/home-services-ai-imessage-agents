import { describe, it, expect, vi } from "vitest";

// Pure logic; keep the Prisma client (pulled in via timezone.ts) from loading.
vi.mock("@/lib/prisma", () => ({ prisma: {} }));

import {
  formatRouteDayLabel,
  resolveRouteDay,
  ROUTE_MAX_DAYS_AHEAD,
  ROUTE_MAX_DAYS_BACK,
} from "@/lib/scheduling/resolve-route-day";

// Fri Oct 23 2026, 10am in New York.
const NOW = new Date("2026-10-23T14:00:00.000Z");
const NY = "America/New_York";

function ok(result: ReturnType<typeof resolveRouteDay>) {
  if (!result.ok) throw new Error(result.message);
  return result.day;
}

describe("resolveRouteDay", () => {
  it("defaults to today on the provider's calendar", () => {
    const day = ok(resolveRouteDay({}, NOW, NY));
    expect(day).toMatchObject({ date: "2026-10-23", when: "today", label: "today" });
    expect(day.dayStart.toISOString()).toBe("2026-10-23T00:00:00.000Z");
    expect(day.dayEnd.toISOString()).toBe("2026-10-24T00:00:00.000Z");
  });

  it("resolves weekdays forward from today", () => {
    expect(ok(resolveRouteDay({ day: "monday" }, NOW, NY)).date).toBe("2026-10-26");
    expect(ok(resolveRouteDay({ day: "Mon" }, NOW, NY)).date).toBe("2026-10-26");
    expect(ok(resolveRouteDay({ day: "thursday" }, NOW, NY)).date).toBe("2026-10-29");
    // Same weekday as today means today.
    expect(ok(resolveRouteDay({ day: "friday" }, NOW, NY)).when).toBe("today");
    // "next monday" is Monday of next week (weeks start Sunday), so on a
    // Friday both it and "next thursday" land in the coming week.
    expect(ok(resolveRouteDay({ day: "next monday" }, NOW, NY)).date).toBe("2026-10-26");
    expect(ok(resolveRouteDay({ day: "next thursday" }, NOW, NY)).date).toBe("2026-10-29");
  });

  it("labels tomorrow and yesterday with the date", () => {
    expect(ok(resolveRouteDay({ day: "tomorrow" }, NOW, NY)).label).toBe(
      "tomorrow (Sat Oct 24)",
    );
    const past = ok(resolveRouteDay({ date: "2026-10-22" }, NOW, NY));
    expect(past).toMatchObject({ when: "past", label: "yesterday (Thu Oct 22)" });
  });

  it("lets date win over day and accepts an ISO date passed as day", () => {
    expect(ok(resolveRouteDay({ day: "tomorrow", date: "2026-11-05" }, NOW, NY)).date).toBe(
      "2026-11-05",
    );
    expect(ok(resolveRouteDay({ day: "2026-11-05" }, NOW, NY)).when).toBe("future");
  });

  it("picks the provider's day, not the UTC day, near midnight", () => {
    // 11:30pm Friday in New York is 03:30 Saturday UTC.
    const lateFriday = new Date("2026-10-24T03:30:00.000Z");
    expect(ok(resolveRouteDay({}, lateFriday, NY)).date).toBe("2026-10-23");
    expect(ok(resolveRouteDay({ day: "tomorrow" }, lateFriday, NY)).date).toBe("2026-10-24");
    // The same instant is already Saturday in London.
    expect(ok(resolveRouteDay({}, lateFriday, "Europe/London")).date).toBe("2026-10-24");
  });

  it("allows the edges of the range and refuses past them", () => {
    expect(ok(resolveRouteDay({ date: "2026-12-22" }, NOW, NY)).when).toBe("future");
    expect(ok(resolveRouteDay({ date: "2026-07-25" }, NOW, NY)).when).toBe("past");

    const ahead = resolveRouteDay({ date: "2026-12-23" }, NOW, NY);
    const back = resolveRouteDay({ date: "2026-07-24" }, NOW, NY);
    expect(ahead).toEqual({
      ok: false,
      message: `Routes cover up to ${ROUTE_MAX_DAYS_AHEAD} days ahead and ${ROUTE_MAX_DAYS_BACK} days back. Wed Dec 23 is outside that, so ask for a closer day.`,
    });
    expect(back.ok).toBe(false);
  });

  it("rejects dates it cannot read", () => {
    for (const date of ["2026-02-30", "10/26", "2026-13-01"]) {
      const result = resolveRouteDay({ date }, NOW, NY);
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.message).toContain("YYYY-MM-DD");
    }
    expect(resolveRouteDay({ day: "the 26th" }, NOW, NY).ok).toBe(false);
  });

  it("keeps user-facing messages free of em dashes", () => {
    const result = resolveRouteDay({ date: "2030-01-01" }, NOW, NY);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.message).not.toMatch(/[–—]/);
  });
});

describe("formatRouteDayLabel", () => {
  it("adds the year only when it differs from the provider's current year", () => {
    expect(formatRouteDayLabel("2026-10-26", "2026-10-23")).toBe("Mon Oct 26");
    expect(formatRouteDayLabel("2027-01-04", "2026-12-30")).toBe("Mon Jan 4 2027");
  });
});
