// "The day we're on your street" (leads and plans spec, decision 16): there are
// no route-area settings. The day is the weekday of the existing plan visits
// nearest the address. Pure; load-street-day.ts reads the visits.

import { haversineKm, type LatLng } from "./geo";

export type DatedPoint = { point: LatLng; weekday: number };

/** Look at this many nearest visits. */
export const STREET_NEIGHBORS = 5;
/** Visits further than this are not on the same street loop. */
export const STREET_RADIUS_KM = 5;

/**
 * Weekday (0 Sunday to 6 Saturday) the business is nearest this point, or
 * null when no plan visit is close. Majority of the nearest visits; a tie goes
 * to the weekday whose visits are closer.
 */
export function streetWeekday(point: LatLng, visits: DatedPoint[]): number | null {
  const near = visits
    .map((v) => ({ weekday: v.weekday, km: haversineKm(point, v.point) }))
    .filter((v) => v.km <= STREET_RADIUS_KM)
    .sort((a, b) => a.km - b.km)
    .slice(0, STREET_NEIGHBORS);
  if (near.length === 0) return null;
  const tally = new Map<number, { count: number; km: number }>();
  for (const v of near) {
    const t = tally.get(v.weekday) ?? { count: 0, km: 0 };
    t.count += 1;
    t.km += v.km;
    tally.set(v.weekday, t);
  }
  const [best] = [...tally.entries()].sort(
    (a, b) => b[1].count - a[1].count || a[1].km / a[1].count - b[1].km / b[1].count || a[0] - b[0],
  );
  return best![0];
}
