/**
 * Service area check for a provider's live quote quiz ("Where's the job?").
 *
 * Pure helpers shared by the server check (src/app/api/forms/public/[formId]/
 * service-area) and the quiz UI. The provider's ZIP list and coordinates stay
 * on the server: the client only ever learns `{ inArea, town }` and the
 * public one-line area label the booking page already shows.
 */

import { simplifyLocationLabel } from "@/records/lib/storefront/service-area-display";

type Point = { latitude: number; longitude: number };

/**
 * The provider's area: `serviceAreaZips`, the travel radius around the profile
 * point, plus the booking-page towns (`provider_service_locations`), which is
 * what the profile editor sets. Server-side only.
 */
export type ProviderServiceArea = {
  zips: string[];
  /** Google place ids of the booking-page towns: picking one is in area. */
  placeIds: string[];
  radiusMiles: number | null;
  /** The profile point, then each booking-page town with coordinates. */
  centers: Point[];
};

/** The place the customer named, resolved through Google Places. */
export type ResolvedQuizPlace = {
  placeId?: string | null;
  zip: string | null;
  latitude: number | null;
  longitude: number | null;
};

/**
 * "in": a ZIP match or inside the radius. "out": the area could be checked and
 * the place is not in it. "unknown": nothing to compare (a town with no ZIP
 * and no radius set), so the quiz carries on rather than turning a customer
 * away on a guess.
 */
export type ServiceAreaDecision = "in" | "out" | "unknown";

/** What the public check endpoint returns. Nothing else, ever. */
export type QuizAreaCheckResponse = { inArea: boolean; town: string | null };

/** City, state and ZIP the customer gave, kept on the lead and customer. */
export type QuizAreaPrefill = { city: string | null; state: string | null; zip: string | null };

const EARTH_RADIUS_MILES = 3958.8;
const ZIP5 = /^\d{5}$/;

/** First five digits of a US ZIP ("30075-1234" → "30075"), or null. */
export function normalizeZip(value: string | null | undefined): string | null {
  const match = value?.trim().match(/^(\d{5})(?:-\d{4})?$/);
  return match ? match[1]! : null;
}

function toFiniteNumber(value: unknown): number | null {
  if (value == null) return null;
  const n = typeof value === "number" ? value : Number(String(value));
  return Number.isFinite(n) ? n : null;
}

function pointFrom(latitude: unknown, longitude: unknown): Point | null {
  const lat = toFiniteNumber(latitude);
  const lng = toFiniteNumber(longitude);
  return lat != null && lng != null ? { latitude: lat, longitude: lng } : null;
}

/** Build the area from profile columns (Prisma Decimal lat/lng welcome). */
export function providerServiceAreaFrom(profile: {
  serviceAreaZips: string[];
  serviceRadiusMiles: number | null;
  latitude: unknown;
  longitude: unknown;
  serviceLocations?: Array<{
    zip?: string | null;
    placeId?: string | null;
    latitude?: unknown;
    longitude?: unknown;
  }>;
}): ProviderServiceArea {
  const towns = profile.serviceLocations ?? [];
  const zips = [...profile.serviceAreaZips, ...towns.map((t) => t.zip ?? null)]
    .map(normalizeZip)
    .filter((z): z is string => !!z);
  const centers = [
    pointFrom(profile.latitude, profile.longitude),
    ...towns.map((t) => pointFrom(t.latitude, t.longitude)),
  ].filter((p): p is Point => p != null);
  return {
    zips: [...new Set(zips)],
    placeIds: [...new Set(towns.map((t) => t.placeId?.trim() ?? "").filter((id) => id.length > 0))],
    radiusMiles:
      profile.serviceRadiusMiles != null && profile.serviceRadiusMiles > 0
        ? profile.serviceRadiusMiles
        : null,
    centers,
  };
}

function canMeasureRadius(area: ProviderServiceArea): boolean {
  return area.radiusMiles != null && area.radiusMiles > 0 && area.centers.length > 0;
}

/**
 * Nothing to check against (no ZIPs, no towns, no usable radius): the quiz
 * skips the step even when the owner turned it on.
 */
export function hasServiceArea(area: ProviderServiceArea): boolean {
  return area.zips.length > 0 || area.placeIds.length > 0 || canMeasureRadius(area);
}

/** Great-circle distance in miles. */
export function haversineMiles(
  a: { latitude: number; longitude: number },
  b: { latitude: number; longitude: number },
): number {
  const rad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = rad(b.latitude - a.latitude);
  const dLng = rad(b.longitude - a.longitude);
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(rad(a.latitude)) * Math.cos(rad(b.latitude)) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_RADIUS_MILES * Math.asin(Math.min(1, Math.sqrt(h)));
}

/**
 * In area = one of the provider's booking-page towns, OR a ZIP on their list,
 * OR within the radius of the profile point or of any listed town.
 */
export function decideServiceArea(
  area: ProviderServiceArea,
  place: ResolvedQuizPlace,
): ServiceAreaDecision {
  if (!hasServiceArea(area)) return "in";
  if (place.placeId && area.placeIds.includes(place.placeId)) return "in";
  const zip = normalizeZip(place.zip);
  if (zip && area.zips.includes(zip)) return "in";
  if (canMeasureRadius(area) && place.latitude != null && place.longitude != null) {
    const at = { latitude: place.latitude, longitude: place.longitude };
    const near = area.centers.some((c) => haversineMiles(c, at) <= area.radiusMiles!);
    return near ? "in" : "out";
  }
  if (zip && area.zips.length > 0) return "out";
  return "unknown";
}

/**
 * The public line for "We currently serve {area}": the towns on the booking
 * page (up to three), else the profile's area label. Never the ZIP list.
 */
export function quizServiceAreaLabel(profile: {
  neighborhood: string | null;
  serviceLocations: Array<{ label: string }>;
}): string | null {
  const towns = [
    ...new Set(profile.serviceLocations.map((l) => simplifyLocationLabel(l.label)).filter(Boolean)),
  ];
  if (towns.length > 0) return towns.slice(0, 3).join(", ");
  return profile.neighborhood?.trim() || null;
}

type PredictionText = { primaryText: string; secondaryText: string };

function stateFrom(text: string): string | null {
  const parts = text.split(",").map((p) => p.trim());
  for (const part of parts) {
    const m = part.match(/^([A-Z]{2})(?:\s+\d{5})?$/);
    if (m && m[1] !== "US") return m[1]!;
  }
  return null;
}

/**
 * City / state / ZIP to carry from the area step into the submission, so the
 * customer record starts with them (and the job address after it). Uses only
 * what the customer typed or picked plus the town the check confirmed.
 */
export function quizAreaPrefill(input: {
  query: string;
  prediction: PredictionText | null;
  town: string | null;
}): QuizAreaPrefill {
  const query = input.query.trim();
  const primary = input.prediction?.primaryText.trim() ?? "";
  const secondary = input.prediction?.secondaryText.trim() ?? "";
  const zip = ZIP5.test(primary) ? primary : (query.match(/\b\d{5}\b/)?.[0] ?? null);
  const predictedCity = ZIP5.test(primary) ? (secondary.split(",")[0]?.trim() ?? "") : primary;
  const city = input.town?.trim() || predictedCity || null;
  const state = stateFrom(secondary) ?? stateFrom(query);
  return { city: city && !ZIP5.test(city) ? city : null, state, zip };
}

/** Server side: keep only well-formed parts of a submitted area. Never throws. */
export function sanitizeQuizArea(raw: unknown): QuizAreaPrefill | null {
  if (!raw || typeof raw !== "object") return null;
  const { city, state, zip } = raw as Record<string, unknown>;
  const cleanCity =
    typeof city === "string" && city.trim() && city.trim().length <= 100 ? city.trim() : null;
  const cleanState =
    typeof state === "string" && /^[A-Za-z]{2}$/.test(state.trim())
      ? state.trim().toUpperCase()
      : null;
  const cleanZip = typeof zip === "string" ? normalizeZip(zip) : null;
  if (!cleanCity && !cleanState && !cleanZip) return null;
  return { city: cleanCity, state: cleanState, zip: cleanZip };
}

/** "Roswell, GA 30075" for the provider's lead text. */
export function formatQuizArea(area: QuizAreaPrefill): string {
  const cityState = [area.city, area.state].filter(Boolean).join(", ");
  return [cityState, area.zip].filter(Boolean).join(" ");
}
