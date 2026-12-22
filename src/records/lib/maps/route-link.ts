// Google Maps multi-stop route links. Shared by the calendar's "route this
// day" button and the Claude connector's get_route tool, so both build the
// same link for the same day. Pure string building; safe on server and client.

export interface RouteStop {
  latitude?: number | null;
  longitude?: number | null;
  /** Fallback text address, used when coordinates are missing/placeholder. */
  address?: string | null;
}

// Some booking-creation paths (manual job entry, quote/lead conversion) don't
// resolve a real geocode and persist (0, 0) as a NOT-NULL placeholder rather
// than leaving it blank (see e.g. src/app/api/jobs/route.ts). Real-world job
// sites are never actually at the equator/prime meridian, so treat exact
// (0, 0) as "no coordinates" and fall back to the text address instead.
function hasUsableCoords(
  lat: number | null | undefined,
  lng: number | null | undefined,
): lat is number {
  return (
    typeof lat === "number" &&
    typeof lng === "number" &&
    Number.isFinite(lat) &&
    Number.isFinite(lng) &&
    !(lat === 0 && lng === 0)
  );
}

function hasUsableAddress(address: string | null | undefined): address is string {
  const trimmed = (address ?? "").trim();
  return trimmed.length > 0 && trimmed !== "—";
}

/** Resolves one stop to a Maps-ready point string, or null if unroutable. */
function stopToPoint(stop: RouteStop): string | null {
  if (hasUsableCoords(stop.latitude, stop.longitude)) {
    return `${stop.latitude},${stop.longitude}`;
  }
  if (hasUsableAddress(stop.address)) {
    return stop.address.trim();
  }
  return null;
}

// The plain `dir/?api=1` URL scheme has no server-side optimization and a
// documented waypoint ceiling (Google: up to ~9 outside a mobile browser).
// Cap defensively so an unusually busy day still produces a working link
// instead of a silently-truncated-by-the-browser one.
const MAX_WAYPOINTS = 9;

/**
 * Builds a Google Maps multi-stop directions URL from an ordered list of job
 * stops (e.g. a day's jobs sorted by scheduled time). Uses the public Maps
 * URL scheme: no API key or billing required. No explicit origin is set, so
 * Maps starts the route from the rider's current location.
 *
 * - Stops with neither usable coordinates nor a usable address are skipped.
 * - Returns null when nothing is left to route.
 * - With exactly one usable stop, returns a direct single-destination link
 *   rather than an (empty) multi-stop route.
 */
export function mapsRouteHref(stops: RouteStop[]): string | null {
  const points = stops.map(stopToPoint).filter((p): p is string => p !== null);

  if (points.length === 0) return null;

  if (points.length === 1) {
    const params = new URLSearchParams({
      api: "1",
      destination: points[0]!,
      travelmode: "driving",
    });
    return `https://www.google.com/maps/dir/?${params.toString()}`;
  }

  const destination = points[points.length - 1]!;
  const waypoints = points.slice(0, -1).slice(0, MAX_WAYPOINTS);
  const params = new URLSearchParams({
    api: "1",
    destination,
    waypoints: waypoints.join("|"),
    travelmode: "driving",
  });
  return `https://www.google.com/maps/dir/?${params.toString()}`;
}
