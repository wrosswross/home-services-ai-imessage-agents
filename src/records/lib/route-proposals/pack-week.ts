// "Vinny packs the week": move plan
// visits between the days the business already works so each day's stops sit
// close together. Pure: no database, no clock. The caller decides which stops
// may move and which day changes can still be told to the customer a day
// ahead; this only searches.
//
// Search: each day's drive is a nearest-neighbor tour from the owner's base
// (or the day's first stop when there's no base). Repeatedly take the single
// move of one plan visit to another working day (its street's day, when the
// caller passes candidateDates) that saves the most driving,
// while the day stays within a working length, until no move saves at least
// MIN_GAIN_MIN. Days are never added: a week packed into 4 days stays 4 days.

import { driveMinutes, type LatLng } from "./geo";

export type RouteStop = {
  /** Booking id. */
  id: string;
  /** Wall-clock calendar date, YYYY-MM-DD. */
  date: string;
  /** Wall-clock start, minutes after midnight. */
  startMin: number;
  durationMin: number;
  point: LatLng | null;
  city: string | null;
  /** A plan visit the route may move (not pinned, no fixed time, located). */
  movable: boolean;
};

export type PackInput = {
  stops: RouteStop[];
  base: LatLng | null;
  /** Can a visit move from one date to the other and still get its day-ahead text? */
  canMove?: (fromDate: string, toDate: string) => boolean;
  /**
   * The only dates a stop may move to (its street's day, decision 16). When
   * left out, any worked day of the week.
   */
  candidateDates?: (stop: RouteStop) => readonly string[];
  minGainMin?: number;
};

export type PackedDay = { date: string; label: string; stops: number };

export type PackedStop = {
  id: string;
  fromDate: string;
  toDate: string;
  fromStartMin: number;
  toStartMin: number;
  order: number;
};

export type PackResult = {
  stops: PackedStop[];
  days: PackedDay[];
  minutesBefore: number;
  minutesAfter: number;
  minutesSaved: number;
};

/** A move must save at least this much driving to be worth a text to a customer. */
export const MIN_GAIN_MIN = 4;
/** Working length a day may grow to (stop time only), unless a day already runs longer. */
export const DAY_CAP_MIN = 8 * 60;
const DEFAULT_DURATION_MIN = 45;

type Located = RouteStop & { point: LatLng };

/** Nearest-neighbor tour: the order and its driving minutes. */
export function tour(
  points: Located[],
  base: LatLng | null,
): { order: Located[]; minutes: number } {
  if (points.length === 0) return { order: [], minutes: 0 };
  const left = [...points].sort((a, b) => a.startMin - b.startMin || a.id.localeCompare(b.id));
  const order: Located[] = [];
  let at: LatLng;
  let minutes = 0;
  if (base) {
    at = base;
  } else {
    const first = left.shift()!;
    order.push(first);
    at = first.point;
  }
  while (left.length > 0) {
    let best = 0;
    let bestMin = Infinity;
    left.forEach((p, i) => {
      const m = driveMinutes(at, p.point);
      if (m < bestMin) {
        bestMin = m;
        best = i;
      }
    });
    const next = left.splice(best, 1)[0]!;
    minutes += bestMin;
    order.push(next);
    at = next.point;
  }
  if (base) minutes += driveMinutes(at, base);
  return { order, minutes };
}

const located = (stops: RouteStop[]): Located[] =>
  stops.filter((s): s is Located => s.point !== null);
const duration = (s: RouteStop) => (s.durationMin > 0 ? s.durationMin : DEFAULT_DURATION_MIN);

/** Up to two place names for a day: "Brookhaven", or "Dunwoody and Perimeter". */
export function dayLabel(stops: RouteStop[]): string {
  const counts = new Map<string, number>();
  for (const s of stops) {
    const city = s.city?.trim();
    if (city) counts.set(city, (counts.get(city) ?? 0) + 1);
  }
  const ranked = [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  if (ranked.length === 0) return "";
  const [first, second] = ranked;
  if (second && second[1] >= Math.max(2, stops.length * 0.3))
    return `${first![0]} and ${second[0]}`;
  return first![0];
}

/**
 * Where a moved visit starts on its new day: its own time when that's free,
 * otherwise right after the day's last visit (rounded up to 15 minutes).
 */
export function placeOnDay(
  moved: RouteStop,
  others: Array<{ startMin: number; durationMin: number }>,
): number {
  const start = moved.startMin;
  const end = start + duration(moved);
  const overlaps = others.some(
    (o) => start < o.startMin + (o.durationMin || DEFAULT_DURATION_MIN) && o.startMin < end,
  );
  if (!overlaps) return start;
  const lastEnd = Math.max(
    ...others.map((o) => o.startMin + (o.durationMin || DEFAULT_DURATION_MIN)),
  );
  return Math.min(Math.ceil(lastEnd / 15) * 15, 24 * 60 - 15);
}

export function packWeek(input: PackInput): PackResult {
  const minGain = input.minGainMin ?? MIN_GAIN_MIN;
  const canMove = input.canMove ?? (() => true);
  const dates = [...new Set(input.stops.map((s) => s.date))].sort();
  const dayOf = new Map(input.stops.map((s) => [s.id, s.date]));
  const byDate = (date: string) => input.stops.filter((s) => dayOf.get(s.id) === date);
  const cost = (stops: RouteStop[]) => tour(located(stops), input.base).minutes;
  const workMin = (stops: RouteStop[]) => stops.reduce((sum, s) => sum + duration(s), 0);

  const dayCost = new Map(dates.map((d) => [d, cost(byDate(d))]));
  const cap = Math.max(DAY_CAP_MIN, ...dates.map((d) => workMin(byDate(d))));
  const minutesBefore = [...dayCost.values()].reduce((a, b) => a + b, 0);

  for (let iteration = 0; iteration < input.stops.length * 3; iteration++) {
    let best: {
      stop: RouteStop;
      to: string;
      gain: number;
      fromCost: number;
      toCost: number;
    } | null = null;
    for (const stop of input.stops) {
      if (!stop.movable || !stop.point) continue;
      const from = dayOf.get(stop.id)!;
      const fromStops = byDate(from);
      const fromCost = cost(fromStops.filter((s) => s.id !== stop.id));
      const targets = input.candidateDates ? input.candidateDates(stop) : dates;
      for (const to of targets) {
        if (to === from || !dates.includes(to) || !canMove(stop.date, to)) continue;
        const toStops = byDate(to);
        if (workMin(toStops) + duration(stop) > cap) continue;
        const toCost = cost([...toStops, stop]);
        const gain = dayCost.get(from)! + dayCost.get(to)! - fromCost - toCost;
        if (gain >= minGain && (!best || gain > best.gain + 1e-9)) {
          best = { stop, to, gain, fromCost, toCost };
        }
      }
    }
    if (!best) break;
    const from = dayOf.get(best.stop.id)!;
    dayOf.set(best.stop.id, best.to);
    dayCost.set(from, best.fromCost);
    dayCost.set(best.to, best.toCost);
  }

  const minutesAfter = [...dayCost.values()].reduce((a, b) => a + b, 0);
  const out: PackedStop[] = [];
  const days: PackedDay[] = [];
  for (const date of dates) {
    const stops = byDate(date);
    if (stops.length === 0) continue;
    const stayed = stops.filter((s) => s.date === date);
    const placed: Array<{ startMin: number; durationMin: number }> = stayed.map((s) => ({
      startMin: s.startMin,
      durationMin: duration(s),
    }));
    const startOf = new Map<string, number>(stayed.map((s) => [s.id, s.startMin]));
    for (const s of stops.filter((x) => x.date !== date).sort((a, b) => a.startMin - b.startMin)) {
      const start = placed.length ? placeOnDay(s, placed) : s.startMin;
      placed.push({ startMin: start, durationMin: duration(s) });
      startOf.set(s.id, start);
    }
    const ordered = tour(located(stops), input.base).order.map((s) => s.id);
    const unlocated = stops.filter((s) => !s.point).map((s) => s.id);
    [...ordered, ...unlocated].forEach((id, i) => {
      const s = stops.find((x) => x.id === id)!;
      out.push({
        id,
        fromDate: s.date,
        toDate: date,
        fromStartMin: s.startMin,
        toStartMin: startOf.get(id)!,
        order: i + 1,
      });
    });
    days.push({ date, label: dayLabel(stops), stops: stops.length });
  }

  return {
    stops: out,
    days,
    minutesBefore,
    minutesAfter,
    minutesSaved: Math.max(0, Math.round(minutesBefore - minutesAfter)),
  };
}

/**
 * Extra driving, in minutes, of moving one stop from its day to another day
 * (negative when it saves). Used to tell the owner what a customer's
 * requested day costs ("Thursday adds 25 min of driving").
 */
export function extraMinutesForMove(
  stops: RouteStop[],
  stopId: string,
  toDate: string,
  base: LatLng | null,
): number | null {
  const stop = stops.find((s) => s.id === stopId);
  if (!stop?.point) return null;
  const cost = (list: RouteStop[]) => tour(located(list), base).minutes;
  const fromDay = stops.filter((s) => s.date === stop.date);
  const toDay = stops.filter((s) => s.date === toDate && s.id !== stopId);
  const before = cost(fromDay) + cost(toDay);
  const after = cost(fromDay.filter((s) => s.id !== stopId)) + cost([...toDay, stop]);
  return Math.round(after - before);
}
