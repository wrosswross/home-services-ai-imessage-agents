// Google Maps Platform calls for the prospect tools (route, customers,
// reviews). Thin fetch wrappers: callers decide what to store. Places content
// other than place ids is never persisted (Places terms).

import { env } from "@/lib/env";
import { logger } from "@/lib/logger";

const PLACES_BASE = "https://places.googleapis.com/v1";
const ROUTES_MATRIX_URL =
  "https://routes.googleapis.com/distanceMatrix/v2:computeRouteMatrix";
const ROUTES_URL = "https://routes.googleapis.com/directions/v2:computeRoutes";
const STATIC_MAP_URL = "https://maps.googleapis.com/maps/api/staticmap";
const TIMEOUT_MS = 10_000;

export type LatLng = { lat: number; lng: number };

export type ResolvedPlace = {
  formattedAddress: string;
  location: LatLng;
};

export type BusinessPlace = {
  placeId: string;
  name: string;
  address: string | null;
  rating: number | null;
  reviewCount: number;
  websiteUri: string | null;
  googleMapsUri: string | null;
  hasHours: boolean;
  photoCount: number;
  reviews: Array<{ rating: number | null; text: string }>;
  location: LatLng | null;
};

function placesKey(): string | null {
  return env.GOOGLE_PLACES_API_KEY?.trim() || null;
}

function routesKey(): string | null {
  // Fall back to the Places key: one Maps Platform key often covers both.
  return env.GOOGLE_ROUTES_API_KEY?.trim() || placesKey();
}

async function postJson(
  url: string,
  key: string,
  fieldMask: string,
  body: unknown,
): Promise<unknown | null> {
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Goog-Api-Key": key,
        "X-Goog-FieldMask": fieldMask,
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!res.ok) {
      logger.warn("prospect.google_request_failed", { url, status: res.status });
      return null;
    }
    return (await res.json()) as unknown;
  } catch (err) {
    logger.warn("prospect.google_request_error", { url, err: String(err) });
    return null;
  }
}

type RawPlace = {
  id?: string;
  displayName?: { text?: string };
  formattedAddress?: string;
  location?: { latitude?: number; longitude?: number };
  rating?: number;
  userRatingCount?: number;
  websiteUri?: string;
  googleMapsUri?: string;
  regularOpeningHours?: unknown;
  photos?: unknown[];
  reviews?: Array<{ rating?: number; text?: { text?: string } }>;
};

function toBusinessPlace(p: RawPlace): BusinessPlace | null {
  if (!p.id) return null;
  return {
    placeId: p.id,
    name: p.displayName?.text ?? "Unknown",
    address: p.formattedAddress ?? null,
    rating: typeof p.rating === "number" ? p.rating : null,
    reviewCount: typeof p.userRatingCount === "number" ? p.userRatingCount : 0,
    websiteUri: p.websiteUri ?? null,
    googleMapsUri: p.googleMapsUri ?? null,
    hasHours: p.regularOpeningHours != null,
    photoCount: Array.isArray(p.photos) ? p.photos.length : 0,
    reviews: (p.reviews ?? [])
      .map((r) => ({ rating: r.rating ?? null, text: r.text?.text?.trim() ?? "" }))
      .filter((r) => r.text.length > 0),
    location:
      typeof p.location?.latitude === "number" && typeof p.location?.longitude === "number"
        ? { lat: p.location.latitude, lng: p.location.longitude }
        : null,
  };
}

const BUSINESS_FIELDS = [
  "id",
  "displayName",
  "formattedAddress",
  "rating",
  "userRatingCount",
  "websiteUri",
  "googleMapsUri",
  "regularOpeningHours",
  "photos",
  "location",
];

/** Text search for businesses (their own listing, or competitors for a trade + area). */
export async function searchBusinesses(
  query: string,
  maxResults = 10,
  near?: { point: LatLng; radiusMeters: number },
): Promise<BusinessPlace[]> {
  const key = placesKey();
  if (!key) return [];
  const data = (await postJson(
    `${PLACES_BASE}/places:searchText`,
    key,
    BUSINESS_FIELDS.map((f) => `places.${f}`).join(","),
    {
      textQuery: query,
      pageSize: Math.min(20, Math.max(1, maxResults)),
      ...(near
        ? {
            locationBias: {
              circle: {
                center: { latitude: near.point.lat, longitude: near.point.lng },
                radius: near.radiusMeters,
              },
            },
          }
        : {}),
    },
  )) as { places?: RawPlace[] } | null;
  return (data?.places ?? []).flatMap((p) => {
    const place = toBusinessPlace(p);
    return place ? [place] : [];
  });
}

/** One listing with its (up to 5) most relevant review texts. */
export async function getBusinessDetails(placeId: string): Promise<BusinessPlace | null> {
  const key = placesKey();
  if (!key) return null;
  try {
    const res = await fetch(
      `${PLACES_BASE}/places/${encodeURIComponent(placeId)}?languageCode=en`,
      {
        headers: {
          "X-Goog-Api-Key": key,
          "X-Goog-FieldMask": [...BUSINESS_FIELDS, "reviews"].join(","),
        },
        signal: AbortSignal.timeout(TIMEOUT_MS),
      },
    );
    if (!res.ok) {
      logger.warn("prospect.place_details_failed", { status: res.status });
      return null;
    }
    return toBusinessPlace((await res.json()) as RawPlace);
  } catch (err) {
    logger.warn("prospect.place_details_error", { err: String(err) });
    return null;
  }
}

/** Check an address against Google: the corrected address plus coordinates. */
export async function resolveAddress(query: string): Promise<ResolvedPlace | null> {
  const key = placesKey();
  const q = query.trim();
  if (!key || q.length < 5) return null;
  const data = (await postJson(
    `${PLACES_BASE}/places:searchText`,
    key,
    "places.formattedAddress,places.location",
    { textQuery: q, pageSize: 1 },
  )) as { places?: RawPlace[] } | null;
  const p = data?.places?.[0];
  const lat = p?.location?.latitude;
  const lng = p?.location?.longitude;
  if (!p?.formattedAddress || typeof lat !== "number" || typeof lng !== "number") {
    return null;
  }
  return { formattedAddress: p.formattedAddress, location: { lat, lng } };
}

function waypoint(p: LatLng) {
  return { location: { latLng: { latitude: p.lat, longitude: p.lng } } };
}

export type DriveMatrix = {
  /** seconds[i][j]: drive time from point i to point j. */
  seconds: number[][];
  meters: number[][];
};

function parseDurationSeconds(value: unknown): number | null {
  if (typeof value !== "string") return null;
  const m = /^(\d+(?:\.\d+)?)s$/.exec(value);
  return m ? Math.round(Number(m[1])) : null;
}

/** All-pairs drive times between points (home base + up to 5 stops). */
export async function computeDriveMatrix(points: LatLng[]): Promise<DriveMatrix | null> {
  const key = routesKey();
  if (!key || points.length < 2) return null;
  const data = await postJson(
    ROUTES_MATRIX_URL,
    key,
    "originIndex,destinationIndex,duration,distanceMeters,condition",
    {
      origins: points.map((p) => ({ waypoint: waypoint(p) })),
      destinations: points.map((p) => ({ waypoint: waypoint(p) })),
      travelMode: "DRIVE",
      routingPreference: "TRAFFIC_UNAWARE",
    },
  );
  if (!Array.isArray(data)) return null;

  const n = points.length;
  const seconds = Array.from({ length: n }, () => Array<number>(n).fill(Infinity));
  const meters = Array.from({ length: n }, () => Array<number>(n).fill(Infinity));
  for (const row of data as Array<Record<string, unknown>>) {
    const i = typeof row.originIndex === "number" ? row.originIndex : 0;
    const j = typeof row.destinationIndex === "number" ? row.destinationIndex : 0;
    if (i === j) {
      seconds[i]![j] = 0;
      meters[i]![j] = 0;
      continue;
    }
    if (row.condition && row.condition !== "ROUTE_EXISTS") continue;
    const s = parseDurationSeconds(row.duration);
    if (s != null) seconds[i]![j] = s;
    if (typeof row.distanceMeters === "number") meters[i]![j] = row.distanceMeters;
  }
  return { seconds, meters };
}

/** Encoded polyline for a fixed stop order, for drawing the route on a map. */
export async function computeRoutePolyline(ordered: LatLng[]): Promise<string | null> {
  const key = routesKey();
  if (!key || ordered.length < 2) return null;
  const data = (await postJson(ROUTES_URL, key, "routes.polyline.encodedPolyline", {
    origin: waypoint(ordered[0]!),
    destination: waypoint(ordered[ordered.length - 1]!),
    intermediates: ordered.slice(1, -1).map(waypoint),
    travelMode: "DRIVE",
    routingPreference: "TRAFFIC_UNAWARE",
  })) as { routes?: Array<{ polyline?: { encodedPolyline?: string } }> } | null;
  return data?.routes?.[0]?.polyline?.encodedPolyline ?? null;
}

const FOREST = "0x033B30";

export type StaticMapMarker = { point: LatLng; label?: string; color?: string };

/**
 * Static Maps URL (server side only: it carries the API key). Markers with a
 * single-character label, plus an optional encoded route line.
 */
export function buildStaticMapUrl(input: {
  markers: StaticMapMarker[];
  polyline?: string | null;
  size?: string;
}): string | null {
  const key = env.GOOGLE_MAPS_STATIC_API_KEY?.trim();
  if (!key || input.markers.length === 0) return null;
  const params = new URLSearchParams({
    size: input.size ?? "640x640",
    scale: "2",
    maptype: "roadmap",
    key,
  });
  const url = new URL(STATIC_MAP_URL);
  url.search = params.toString();
  for (const m of input.markers) {
    const label = m.label ? `|label:${m.label.slice(0, 1).toUpperCase()}` : "|size:small";
    url.searchParams.append(
      "markers",
      `color:${m.color ?? FOREST}${label}|${m.point.lat.toFixed(6)},${m.point.lng.toFixed(6)}`,
    );
  }
  if (input.polyline) {
    url.searchParams.append("path", `color:${FOREST}CC|weight:5|enc:${input.polyline}`);
  }
  return url.toString();
}

/** Google's own "leave a review" link for a listing. */
export function buildWriteReviewUrl(placeId: string): string {
  return `https://search.google.com/local/writereview?placeid=${encodeURIComponent(placeId)}`;
}
