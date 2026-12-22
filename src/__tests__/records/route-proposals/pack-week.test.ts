import { describe, expect, it } from "vitest";

import { driveMinutes } from "@/records/lib/route-proposals/geo";
import {
  dayLabel,
  extraMinutesForMove,
  packWeek,
  placeOnDay,
  type RouteStop,
} from "@/records/lib/route-proposals/pack-week";
import { streetWeekday } from "@/records/lib/route-proposals/street-day";

// North Atlanta: two tight clusters about 12 km apart.
const DUNWOODY = { lat: 33.946, lng: -84.334 };
const BROOKHAVEN = { lat: 33.865, lng: -84.336 };
const near = (p: { lat: number; lng: number }, i: number) => ({
  lat: p.lat + i * 0.002,
  lng: p.lng + i * 0.002,
});

function stop(
  id: string,
  date: string,
  startMin: number,
  at: { lat: number; lng: number } | null,
  extra: Partial<RouteStop> = {},
): RouteStop {
  return { id, date, startMin, durationMin: 45, point: at, city: null, movable: true, ...extra };
}

const MON = "2027-03-01";
const TUE = "2027-03-02";

describe("packWeek", () => {
  it("moves a stray visit onto the day its street is worked, and saves driving", () => {
    const stops = [
      stop("m1", MON, 480, near(DUNWOODY, 0), { city: "Dunwoody" }),
      stop("m2", MON, 525, near(DUNWOODY, 1), { city: "Dunwoody" }),
      stop("m3", MON, 570, near(BROOKHAVEN, 0), { city: "Brookhaven" }), // stray
      stop("t1", TUE, 480, near(BROOKHAVEN, 1), { city: "Brookhaven" }),
      stop("t2", TUE, 525, near(BROOKHAVEN, 2), { city: "Brookhaven" }),
    ];
    const result = packWeek({ stops, base: null });
    const m3 = result.stops.find((s) => s.id === "m3")!;
    expect(m3.toDate).toBe(TUE);
    expect(result.minutesSaved).toBeGreaterThan(10);
    expect(result.days.map((d) => [d.date, d.stops, d.label])).toEqual([
      [MON, 2, "Dunwoody"],
      [TUE, 3, "Brookhaven"],
    ]);
    // Visits that stay keep their slots.
    expect(result.stops.filter((s) => s.id !== "m3").every((s) => s.fromDate === s.toDate)).toBe(
      true,
    );
  });

  it("never moves a fixed stop, and respects the day-ahead rule", () => {
    const stops = [
      stop("m1", MON, 480, near(DUNWOODY, 0)),
      stop("m3", MON, 570, near(BROOKHAVEN, 0), { movable: false }),
      stop("t1", TUE, 480, near(BROOKHAVEN, 1)),
    ];
    expect(packWeek({ stops, base: null }).stops.every((s) => s.fromDate === s.toDate)).toBe(true);

    const free = stops.map((s) => ({ ...s, movable: true }));
    const blocked = packWeek({ stops: free, base: null, canMove: () => false });
    expect(blocked.stops.every((s) => s.fromDate === s.toDate)).toBe(true);
    expect(blocked.minutesSaved).toBe(0);
  });

  it("does not add working days or overfill a day", () => {
    const full = Array.from({ length: 11 }, (_, i) =>
      stop(`t${i}`, TUE, 480 + i * 45, near(BROOKHAVEN, i % 3)),
    );
    const stops = [
      stop("m1", MON, 480, near(DUNWOODY, 0)),
      stop("m2", MON, 525, near(BROOKHAVEN, 0)),
      ...full,
    ];
    const result = packWeek({ stops, base: null });
    // Tuesday is already 8h15 of stops: the cap is its own length, so nothing more fits.
    expect(result.stops.find((s) => s.id === "m2")!.toDate).toBe(MON);
    expect(result.days.map((d) => d.date)).toEqual([MON, TUE]);
  });

  it("places a moved visit after the day's last stop when its time is taken", () => {
    const moved = stop("x", MON, 540, null);
    expect(placeOnDay(moved, [{ startMin: 480, durationMin: 45 }])).toBe(540);
    expect(
      placeOnDay(moved, [
        { startMin: 540, durationMin: 45 },
        { startMin: 600, durationMin: 50 },
      ]),
    ).toBe(660);
  });

  it("names a day by its one or two main places", () => {
    const at = (city: string) => stop(city + Math.random(), MON, 0, null, { city });
    expect(dayLabel([at("Brookhaven"), at("Brookhaven"), at("Chamblee")])).toBe("Brookhaven");
    expect(dayLabel([at("Dunwoody"), at("Dunwoody"), at("Perimeter"), at("Perimeter")])).toBe(
      "Dunwoody and Perimeter",
    );
    expect(dayLabel([stop("a", MON, 0, null)])).toBe("");
  });

  it("prices a requested day in extra driving", () => {
    const stops = [
      stop("t1", TUE, 480, near(BROOKHAVEN, 0)),
      stop("kim", TUE, 525, near(BROOKHAVEN, 1)),
      stop("h1", "2027-03-04", 480, near(DUNWOODY, 0)),
    ];
    const extra = extraMinutesForMove(stops, "kim", "2027-03-04", null)!;
    expect(extra).toBeGreaterThan(10);
    expect(extra).toBeLessThanOrEqual(Math.ceil(driveMinutes(near(BROOKHAVEN, 1), DUNWOODY)));
    expect(extraMinutesForMove(stops, "missing", TUE, null)).toBeNull();
  });
});

describe("packWeek with street days", () => {
  it("only moves a visit to the day its street is worked", () => {
    const stops = [
      stop("m1", MON, 480, near(DUNWOODY, 0)),
      stop("m3", MON, 570, near(BROOKHAVEN, 0)),
      stop("t1", TUE, 480, near(BROOKHAVEN, 1)),
      stop("t2", TUE, 525, near(BROOKHAVEN, 2)),
    ];
    const none = packWeek({ stops, base: null, candidateDates: () => [] });
    expect(none.stops.every((s) => s.fromDate === s.toDate)).toBe(true);
    const tuesday = packWeek({
      stops,
      base: null,
      candidateDates: (s) => (s.id === "m3" ? [TUE] : []),
    });
    expect(tuesday.stops.find((s) => s.id === "m3")!.toDate).toBe(TUE);
  });
});

describe("streetWeekday", () => {
  it("is the weekday of the nearest plan visits", () => {
    const visits = [
      { point: near(BROOKHAVEN, 0), weekday: 2 },
      { point: near(BROOKHAVEN, 1), weekday: 2 },
      { point: near(BROOKHAVEN, 2), weekday: 3 },
      { point: near(DUNWOODY, 0), weekday: 1 },
    ];
    expect(streetWeekday(near(BROOKHAVEN, 1), visits)).toBe(2);
    expect(streetWeekday(near(DUNWOODY, 1), visits)).toBe(1);
    expect(streetWeekday({ lat: 34.5, lng: -84.3 }, visits)).toBeNull();
  });
});
