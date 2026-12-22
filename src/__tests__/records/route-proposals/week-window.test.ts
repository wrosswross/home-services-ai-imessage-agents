import { describe, expect, it } from "vitest";

import { toLatLng } from "@/records/lib/route-proposals/geo";
import { sameWeekDate } from "@/records/lib/route-proposals/requests";
import {
  canNoticeMove,
  daysBetween,
  noticeAtFor,
  proposalWeekStart,
  tomorrowKey,
} from "@/records/lib/route-proposals/week-window";

const NY = "America/New_York";

describe("proposalWeekStart", () => {
  it("opens Sunday at 5 PM for next week and stays through Monday", () => {
    expect(proposalWeekStart(new Date("2027-02-28T21:30:00Z"), NY)).toBeNull(); // Sun 4:30 PM
    expect(proposalWeekStart(new Date("2027-02-28T22:00:00Z"), NY)).toBe("2027-03-01"); // Sun 5 PM
    expect(proposalWeekStart(new Date("2027-03-01T15:00:00Z"), NY)).toBe("2027-03-01"); // Mon
    expect(proposalWeekStart(new Date("2027-03-02T15:00:00Z"), NY)).toBeNull(); // Tue
  });
});

describe("day-ahead timing", () => {
  const sunEvening = new Date("2027-02-28T23:00:00Z"); // Sun 6 PM ET

  it("allows a move until 9 PM the evening before the earlier day", () => {
    expect(canNoticeMove("2027-03-03", "2027-03-01", sunEvening, NY)).toBe(true);
    expect(canNoticeMove("2027-03-03", "2027-03-01", new Date("2027-03-01T02:30:00Z"), NY)).toBe(
      false,
    ); // Sun 9:30 PM
    expect(canNoticeMove("2027-03-03", "2027-03-04", new Date("2027-03-01T15:00:00Z"), NY)).toBe(
      true,
    );
  });

  it("sends at 5 PM the day before the earlier day, or now when that passed", () => {
    expect(noticeAtFor("2027-03-03", "2027-03-04", sunEvening, NY).toISOString()).toBe(
      "2027-03-02T22:00:00.000Z",
    );
    expect(noticeAtFor("2027-03-03", "2027-03-01", sunEvening, NY)).toEqual(sunEvening);
  });

  it("knows tomorrow and whole days", () => {
    expect(tomorrowKey(sunEvening, NY)).toBe("2027-03-01");
    expect(daysBetween(new Date("2027-03-03T13:00:00Z"), new Date("2027-03-01T08:00:00Z"))).toBe(
      -2,
    );
    expect(sameWeekDate("2027-03-02", 4)).toBe("2027-03-04");
    expect(sameWeekDate("2027-03-02", 0)).toBe("2027-03-07");
  });

  it("treats 0,0 as no location", () => {
    expect(toLatLng(0, 0)).toBeNull();
    expect(toLatLng("33.9", "-84.3")).toEqual({ lat: 33.9, lng: -84.3 });
  });
});
