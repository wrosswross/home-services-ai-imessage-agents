// Distance and driving-time estimates for the weekly route.
//
// Village has no road-routing provider, so driving is estimated from straight
// lines: haversine distance, a road factor for streets that don't run as the
// crow flies, and a suburban average speed. The numbers only rank choices and
// give the owner a rough "minutes less driving"; they are never billed.

export type LatLng = { lat: number; lng: number };

const EARTH_RADIUS_KM = 6371;
/** Streets run about 30% longer than the straight line in suburbs. */
export const ROAD_FACTOR = 1.3;
/** Average speed between residential stops, km/h. */
export const AVERAGE_SPEED_KMH = 40;

const toRad = (deg: number) => (deg * Math.PI) / 180;

export function haversineKm(a: LatLng, b: LatLng): number {
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** Estimated minutes of driving between two points. */
export function driveMinutes(a: LatLng, b: LatLng): number {
  return ((haversineKm(a, b) * ROAD_FACTOR) / AVERAGE_SPEED_KMH) * 60;
}

/**
 * A usable coordinate. Bookings store 0,0 when no address was geocoded
 * (recurrence-generator's toCoord fallback), so 0,0 counts as unknown.
 */
export function toLatLng(lat: unknown, lng: unknown): LatLng | null {
  const la = Number(typeof lat === "object" && lat !== null ? String(lat) : lat);
  const ln = Number(typeof lng === "object" && lng !== null ? String(lng) : lng);
  if (!Number.isFinite(la) || !Number.isFinite(ln)) return null;
  if (la === 0 && ln === 0) return null;
  if (Math.abs(la) > 90 || Math.abs(ln) > 180) return null;
  return { lat: la, lng: ln };
}
