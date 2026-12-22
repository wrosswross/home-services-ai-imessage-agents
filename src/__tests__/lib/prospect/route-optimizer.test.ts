import { describe, expect, it } from "vitest";

import {
  bestOrder,
  buildGoogleMapsDirectionsUrl,
  formatClock,
  formatDuration,
  parseClock,
  simulateOrder,
  type OptimizerStop,
} from "@/lib/prospect/route-optimizer";
import type { DriveMatrix } from "@/lib/prospect/google";

// Points on a line: home 0, A at 10, B at 20, C at 30 (minutes apart).
function lineMatrix(positions: number[]): DriveMatrix {
  const seconds = positions.map((a) => positions.map((b) => Math.abs(a - b) * 60));
  const meters = positions.map((a) => positions.map((b) => Math.abs(a - b) * 1000));
  return { seconds, meters };
}

const plain = (n: number): OptimizerStop[] =>
  Array.from({ length: n }, () => ({
    serviceMinutes: 30,
    arriveAfterMinutes: null,
    arriveBeforeMinutes: null,
  }));

describe("route optimizer", () => {
  it("visits stops on a line in order of distance", () => {
    // Given order C, A, B (indices 2, 0, 1) is wasteful.
    const matrix = lineMatrix([0, 10, 20, 30]);
    const best = bestOrder(plain(3), matrix, 8 * 60, false);
    expect(best.order).toEqual([0, 1, 2]);
    expect(best.driveSeconds).toBe(30 * 60);
    const given = simulateOrder([2, 0, 1], plain(3), matrix, 8 * 60, false);
    expect(given.driveSeconds).toBe((30 + 20 + 10) * 60);
  });

  it("honors an arrive-before window even when it costs more driving", () => {
    const matrix = lineMatrix([0, 10, 20, 30]);
    const stops = plain(3);
    // The farthest stop must be reached by 8:35.
    stops[2] = { serviceMinutes: 30, arriveAfterMinutes: null, arriveBeforeMinutes: 8 * 60 + 35 };
    const best = bestOrder(stops, matrix, 8 * 60, false);
    expect(best.order[0]).toBe(2);
    expect(best.lateMinutes).toBe(0);
    expect(best.etaMinutes[0]).toBe(8 * 60 + 30);
  });

  it("waits for an arrive-after window", () => {
    const matrix = lineMatrix([0, 10]);
    const stops: OptimizerStop[] = [
      { serviceMinutes: 30, arriveAfterMinutes: 9 * 60, arriveBeforeMinutes: null },
    ];
    const result = simulateOrder([0], stops, matrix, 8 * 60, true);
    expect(result.etaMinutes).toEqual([9 * 60]);
    expect(result.driveSeconds).toBe(20 * 60);
  });

  it("skips orders with an undrivable leg", () => {
    const matrix = lineMatrix([0, 10, 20]);
    matrix.seconds[0]![2] = Infinity;
    const best = bestOrder(plain(2), matrix, 8 * 60, false);
    expect(best.order).toEqual([0, 1]);
  });
});

describe("route formatting", () => {
  it("parses and formats clock times", () => {
    expect(parseClock("9:05")).toBe(545);
    expect(parseClock("25:00")).toBeNull();
    expect(parseClock("noon")).toBeNull();
    expect(formatClock(545)).toBe("9:05 AM");
    expect(formatClock(13 * 60 + 30)).toBe("1:30 PM");
    expect(formatClock(12 * 60)).toBe("12:00 PM");
  });

  it("formats durations", () => {
    expect(formatDuration(50 * 60)).toBe("50 min");
    expect(formatDuration(110 * 60)).toBe("1h 50m");
    expect(formatDuration(120 * 60)).toBe("2h");
  });

  it("builds one Google Maps link with the last stop as destination", () => {
    const url = new URL(
      buildGoogleMapsDirectionsUrl([
        { address: "412 Oak St, Decatur, GA" },
        { address: "88 Ponce Pl, Decatur, GA" },
        { address: "17 Mills Ave, Kirkwood, GA" },
      ]),
    );
    expect(url.origin + url.pathname).toBe("https://www.google.com/maps/dir/");
    expect(url.searchParams.get("api")).toBe("1");
    expect(url.searchParams.get("destination")).toBe("17 Mills Ave, Kirkwood, GA");
    expect(url.searchParams.get("waypoints")).toBe("412 Oak St, Decatur, GA|88 Ponce Pl, Decatur, GA");
    expect(url.searchParams.has("origin")).toBe(false);
  });
});
