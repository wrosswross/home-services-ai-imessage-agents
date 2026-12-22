import { env } from "@/lib/env";

export type GeocodeAddressParts = {
  addressLine1?: string | null;
  city?: string | null;
  state?: string | null;
  zip?: string | null;
};

const PLACEHOLDERS = new Set(["", "-", "\u2014", "00000", "TBD"]);

function cleanPart(value: string | null | undefined): string {
  const trimmed = value?.trim() ?? "";
  if (PLACEHOLDERS.has(trimmed) || PLACEHOLDERS.has(trimmed.toUpperCase())) {
    return "";
  }
  return trimmed;
}

function buildQuery(parts: GeocodeAddressParts): string {
  return [cleanPart(parts.addressLine1), cleanPart(parts.city), cleanPart(parts.state), cleanPart(parts.zip)]
    .filter(Boolean)
    .join(", ");
}

function warnGeocode(reason: string): void {
  console.warn(JSON.stringify({ level: "warn", message: "geocode_address_failed", reason }));
}

/**
 * Best-effort Places geocode for booking writers. Returns null instead of
 * throwing so a Places outage cannot block a booking insert (those rows
 * already persist the 0,0 unverified-location sentinel).
 */
export async function geocodeAddress(
  parts: GeocodeAddressParts,
): Promise<{ latitude: number; longitude: number } | null> {
  const query = buildQuery(parts);
  if (query.length < 5) return null;

  const key = env.GOOGLE_PLACES_API_KEY?.trim();
  if (!key) {
    warnGeocode("missing_api_key");
    return null;
  }

  try {
    const resp = await fetch("https://places.googleapis.com/v1/places:searchText", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Goog-Api-Key": key,
        "X-Goog-FieldMask": "places.location",
      },
      body: JSON.stringify({ textQuery: query, maxResultCount: 1 }),
      signal: AbortSignal.timeout(5000),
    });
    if (!resp.ok) {
      warnGeocode(`http_${resp.status}`);
      return null;
    }
    const data = (await resp.json()) as {
      places?: Array<{ location?: { latitude?: number; longitude?: number } }>;
    };
    const loc = data.places?.[0]?.location;
    if (loc?.latitude == null || loc.longitude == null) {
      warnGeocode("no_match");
      return null;
    }
    return { latitude: loc.latitude, longitude: loc.longitude };
  } catch (error) {
    const reason = error instanceof Error ? error.message : "upstream_error";
    warnGeocode(reason);
    return null;
  }
}
