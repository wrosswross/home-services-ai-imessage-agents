import { describe, it, expect } from "vitest";
import {
  getMondayOfWeek,
  getWeekDates,
  getBookableWeekDates,
  toIsoDate,
} from "@/records/lib/availability/utils";

// All dates are UTC. We pick a known week: Mon 2026-06-29 .. Sun 2026-07-05.
const MONDAY = new Date("2026-06-29T12:00:00Z");

describe("getMondayOfWeek", () => {
  it("returns the same Monday for a Monday", () => {
    expect(toIsoDate(getMondayOfWeek(new Date("2026-06-29T12:00:00Z")))).toBe("2026-06-29");
  });

  it("snaps a mid-week day back to its Monday", () => {
    // Wednesday 2026-07-01 belongs to the week starting Mon 2026-06-29.
    expect(toIsoDate(getMondayOfWeek(new Date("2026-07-01T12:00:00Z")))).toBe("2026-06-29");
  });

  it("treats Sunday as the end of the week (Monday is 6 days earlier)", () => {
    expect(toIsoDate(getMondayOfWeek(new Date("2026-07-05T12:00:00Z")))).toBe("2026-06-29");
  });

  it("zeroes the time to UTC midnight", () => {
    const monday = getMondayOfWeek(new Date("2026-07-01T23:59:59Z"));
    expect(monday.getUTCHours()).toBe(0);
    expect(monday.getUTCMinutes()).toBe(0);
  });
});

describe("getWeekDates", () => {
  it("returns 7 consecutive ISO dates starting at the Monday", () => {
    expect(getWeekDates(getMondayOfWeek(MONDAY))).toEqual([
      "2026-06-29",
      "2026-06-30",
      "2026-07-01",
      "2026-07-02",
      "2026-07-03",
      "2026-07-04",
      "2026-07-05",
    ]);
  });
});

describe("getBookableWeekDates — customer calendar never shows past days", () => {
  const monday = getMondayOfWeek(MONDAY);

  it("keeps the whole week when today is the Monday", () => {
    const today = new Date("2026-06-29T08:00:00Z");
    expect(getBookableWeekDates(monday, today)).toHaveLength(7);
    expect(getBookableWeekDates(monday, today)[0]).toBe("2026-06-29");
  });

  it("drops days before today for the current (mid-week) week", () => {
    // This is the regression: a Monday-anchored week used to render Mon/Tue as
    // selectable even though today is Wednesday.
    const today = new Date("2026-07-01T08:00:00Z");
    const dates = getBookableWeekDates(monday, today);
    expect(dates).toEqual(["2026-07-01", "2026-07-02", "2026-07-03", "2026-07-04", "2026-07-05"]);
    // First visible day is today; never earlier.
    expect(dates[0]).toBe("2026-07-01");
    expect(dates.some((d) => d < "2026-07-01")).toBe(false);
  });

  it("returns a fully-future week untouched (all seven days)", () => {
    const nextMonday = getMondayOfWeek(new Date("2026-07-06T12:00:00Z"));
    const today = new Date("2026-07-01T08:00:00Z");
    expect(getBookableWeekDates(nextMonday, today)).toHaveLength(7);
  });

  it("returns nothing for a week entirely in the past", () => {
    const prevMonday = getMondayOfWeek(new Date("2026-06-22T12:00:00Z"));
    const today = new Date("2026-06-29T08:00:00Z");
    expect(getBookableWeekDates(prevMonday, today)).toEqual([]);
  });
});
