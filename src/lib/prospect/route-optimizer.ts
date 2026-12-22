// Pure route math for prospect route planning: try every visit order (5 stops
// is 120 orders) and pick the fastest one that respects arrival windows. No I/O.

import type { DriveMatrix } from "@/lib/prospect/google";

export type OptimizerStop = {
  serviceMinutes: number;
  arriveAfterMinutes: number | null;
  arriveBeforeMinutes: number | null;
};

export type OrderResult = {
  /** Stop indices (0-based into stops) in visit order. */
  order: number[];
  etaMinutes: number[];
  driveSeconds: number;
  driveMeters: number;
  lateMinutes: number;
};

/** Walk one visit order. Matrix index 0 is home base; stop i is matrix i + 1. */
export function simulateOrder(
  order: number[],
  stops: OptimizerStop[],
  matrix: DriveMatrix,
  startMinutes: number,
  returnHome: boolean,
): OrderResult {
  let t = startMinutes;
  let pos = 0;
  let driveSeconds = 0;
  let driveMeters = 0;
  let lateMinutes = 0;
  const etaMinutes: number[] = [];
  for (const idx of order) {
    const stop = stops[idx]!;
    const node = idx + 1;
    const leg = matrix.seconds[pos]![node]!;
    driveSeconds += leg;
    driveMeters += matrix.meters[pos]![node]!;
    t += leg / 60;
    if (stop.arriveAfterMinutes != null && t < stop.arriveAfterMinutes) {
      t = stop.arriveAfterMinutes;
    }
    if (stop.arriveBeforeMinutes != null && t > stop.arriveBeforeMinutes) {
      lateMinutes += t - stop.arriveBeforeMinutes;
    }
    etaMinutes.push(Math.round(t));
    t += stop.serviceMinutes;
    pos = node;
  }
  if (returnHome && order.length > 0) {
    driveSeconds += matrix.seconds[pos]![0]!;
    driveMeters += matrix.meters[pos]![0]!;
  }
  return { order, etaMinutes, driveSeconds, driveMeters, lateMinutes };
}

function permutations(n: number): number[][] {
  if (n === 0) return [[]];
  const out: number[][] = [];
  const walk = (prefix: number[], rest: number[]) => {
    if (rest.length === 0) {
      out.push(prefix);
      return;
    }
    rest.forEach((value, i) => {
      walk([...prefix, value], [...rest.slice(0, i), ...rest.slice(i + 1)]);
    });
  };
  walk([], Array.from({ length: n }, (_, i) => i));
  return out;
}

/** Fewest late minutes first, then least driving. */
export function bestOrder(
  stops: OptimizerStop[],
  matrix: DriveMatrix,
  startMinutes: number,
  returnHome: boolean,
): OrderResult {
  let best: OrderResult | null = null;
  for (const order of permutations(stops.length)) {
    const result = simulateOrder(order, stops, matrix, startMinutes, returnHome);
    if (!Number.isFinite(result.driveSeconds)) continue;
    if (
      !best ||
      result.lateMinutes < best.lateMinutes ||
      (result.lateMinutes === best.lateMinutes && result.driveSeconds < best.driveSeconds)
    ) {
      best = result;
    }
  }
  if (!best) throw new Error("no_drivable_order");
  return best;
}

// ─── Formatting helpers ──────────────────────────────────────────────────────

export function parseClock(value: string | undefined): number | null {
  if (!value) return null;
  const m = /^(\d{1,2}):(\d{2})$/.exec(value.trim());
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (h > 23 || min > 59) return null;
  return h * 60 + min;
}

export function formatClock(minutes: number): string {
  const h24 = Math.floor(minutes / 60) % 24;
  const min = Math.round(minutes % 60);
  const suffix = h24 >= 12 ? "PM" : "AM";
  const h12 = h24 % 12 === 0 ? 12 : h24 % 12;
  return `${h12}:${String(min).padStart(2, "0")} ${suffix}`;
}

export function formatDuration(seconds: number): string {
  const totalMin = Math.round(seconds / 60);
  const h = Math.floor(totalMin / 60);
  const m = totalMin % 60;
  if (h === 0) return `${m} min`;
  return m === 0 ? `${h}h` : `${h}h ${m}m`;
}

export function metersToMiles(meters: number): number {
  return Math.round((meters / 1609.344) * 10) / 10;
}

/**
 * One link that opens the whole day in Google Maps. Origin is left out so it
 * starts from wherever they are. The Google Maps app takes up to 9 stops;
 * mobile browsers without the app only take 3, which is why routes stay at 5.
 */
export function buildGoogleMapsDirectionsUrl(stops: Array<{ address: string }>): string {
  const url = new URL("https://www.google.com/maps/dir/");
  url.searchParams.set("api", "1");
  url.searchParams.set("destination", stops[stops.length - 1]!.address);
  const waypoints = stops.slice(0, -1).map((s) => s.address);
  if (waypoints.length > 0) url.searchParams.set("waypoints", waypoints.join("|"));
  url.searchParams.set("travelmode", "driving");
  return url.toString();
}

