const PLACES_AUTOCOMPLETE_URL = "https://places.googleapis.com/v1/places:autocomplete";
const PLACES_DETAILS_URL_BASE = "https://places.googleapis.com/v1/places";

export class MissingPlacesKeyError extends Error {
  constructor() {
    super("Missing GOOGLE_PLACES_API_KEY");
    this.name = "MissingPlacesKeyError";
  }
}

export class PlacesUpstreamError extends Error {
  status: number;
  constructor(status: number, body: string) {
    super(`Google Places request failed (${status}): ${body}`);
    this.name = "PlacesUpstreamError";
    this.status = status;
  }
}

function requiredPlacesKey(): string {
  const key = process.env.GOOGLE_PLACES_API_KEY;
  if (!key?.trim()) {
    throw new MissingPlacesKeyError();
  }
  return key;
}

export interface PlacePrediction {
  placeId: string;
  primaryText: string;
  secondaryText: string;
  description: string;
}

export interface PlaceDetails {
  placeId: string;
  formattedAddress: string;
}

type AutocompleteResponse = {
  suggestions?: Array<{
    placePrediction?: {
      placeId?: string;
      text?: { text?: string };
      structuredFormat?: {
        mainText?: { text?: string };
        secondaryText?: { text?: string };
      };
    };
  }>;
};

type PlaceDetailsResponse = {
  id?: string;
  formattedAddress?: string;
  shortFormattedAddress?: string;
  displayName?: { text?: string };
};

// Shared autocomplete request. `includedPrimaryTypes` biases the results:
// "(regions)" is a Places-API type collection favouring cities/areas (used for
// a provider's service area in onboarding); "geocode" favours street addresses
// (used for job-site / customer addresses). NOTE: the legacy value "address" is
// NOT valid in the Places API (New); it returns HTTP 400 INVALID_ARGUMENT ,
// so we use "geocode", the new-API equivalent for address lookups.
async function runAutocomplete(
  query: string,
  includedPrimaryTypes: string[],
): Promise<PlacePrediction[]> {
  const trimmed = query.trim();
  if (trimmed.length < 2) return [];

  const apiKey = requiredPlacesKey();

  const res = await fetch(PLACES_AUTOCOMPLETE_URL, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Goog-Api-Key": apiKey,
    },
    body: JSON.stringify({
      input: trimmed,
      includedRegionCodes: ["us"],
      includedPrimaryTypes,
    }),
  });

  if (!res.ok) {
    const body = await res.text();
    throw new PlacesUpstreamError(res.status, body);
  }

  const data = (await res.json()) as AutocompleteResponse;

  return (data.suggestions ?? [])
    .map((s) => s.placePrediction)
    .filter((p): p is NonNullable<typeof p> => Boolean(p?.placeId))
    .map((p) => ({
      placeId: p.placeId as string,
      primaryText: p.structuredFormat?.mainText?.text ?? p.text?.text ?? "",
      secondaryText: p.structuredFormat?.secondaryText?.text ?? "",
      description: p.text?.text ?? p.structuredFormat?.mainText?.text ?? "",
    }));
}

/** Region/city predictions (service-area selection: onboarding & profile). */
export async function fetchPlaceAutocomplete(query: string): Promise<PlacePrediction[]> {
  return runAutocomplete(query, ["(regions)"]);
}

/** Street-address predictions (job-site selection: calendar booking modal). */
export async function fetchAddressAutocomplete(query: string): Promise<PlacePrediction[]> {
  return runAutocomplete(query, ["geocode"]);
}

export async function fetchPlaceDetails(placeId: string): Promise<PlaceDetails> {
  const id = placeId.trim();
  if (!id) {
    throw new Error("fetchPlaceDetails: placeId is required");
  }

  const apiKey = requiredPlacesKey();

  const res = await fetch(`${PLACES_DETAILS_URL_BASE}/${encodeURIComponent(id)}`, {
    method: "GET",
    headers: {
      "Content-Type": "application/json",
      "X-Goog-Api-Key": apiKey,
      "X-Goog-FieldMask": "id,formattedAddress,shortFormattedAddress,displayName",
    },
  });

  if (!res.ok) {
    const body = await res.text();
    throw new PlacesUpstreamError(res.status, body);
  }

  const data = (await res.json()) as PlaceDetailsResponse;

  const label =
    data.shortFormattedAddress?.trim() ||
    data.formattedAddress?.trim() ||
    data.displayName?.text?.trim() ||
    "";

  return {
    placeId: data.id ?? id,
    formattedAddress: label,
  };
}

/**
 * Structured job-site address. Unlike PlaceDetails (a label only), this returns
 * the geocode + parsed components a Booking needs (non-null lat/long + city/
 * state/zip). Used by the calendar booking modal's smart address field.
 */
export interface AddressDetails {
  placeId: string;
  formattedAddress: string;
  latitude: number | null;
  longitude: number | null;
  addressLine1: string;
  city: string;
  state: string;
  zip: string;
}

// Google Places (New) returns each component as { longText, shortText, types }.
type AddressComponent = {
  longText?: string;
  shortText?: string;
  types?: string[];
};

type PlaceAddressDetailsResponse = PlaceDetailsResponse & {
  location?: { latitude?: number; longitude?: number };
  addressComponents?: AddressComponent[];
};

function pickComponent(comps: AddressComponent[], type: string, short = false): string {
  const match = comps.find((c) => c.types?.includes(type));
  if (!match) return "";
  return (short ? match.shortText : match.longText)?.trim() ?? "";
}

/**
 * Flatten Google's addressComponents into the four fields a Booking stores.
 * Exported for unit testing. `city` falls back through the common Google
 * locality variants; `state` uses the 2-letter shortText.
 */
export function parseAddressComponents(comps: AddressComponent[]): {
  addressLine1: string;
  city: string;
  state: string;
  zip: string;
} {
  const streetNumber = pickComponent(comps, "street_number");
  const route = pickComponent(comps, "route");
  const city =
    pickComponent(comps, "locality") ||
    pickComponent(comps, "postal_town") ||
    pickComponent(comps, "sublocality") ||
    pickComponent(comps, "sublocality_level_1");
  const state = pickComponent(comps, "administrative_area_level_1", true);
  const zip = pickComponent(comps, "postal_code");
  const addressLine1 = [streetNumber, route].filter(Boolean).join(" ").trim();
  return { addressLine1, city, state, zip };
}

/**
 * Best-effort free-text → structured address: autocomplete the query, take the
 * top prediction, and resolve details. Returns null when Places finds nothing
 * usable (no predictions or missing lat/lng).
 */
export async function resolveAddressFromText(query: string): Promise<AddressDetails | null> {
  const trimmed = query.trim();
  if (trimmed.length < 2) return null;
  const predictions = await fetchAddressAutocomplete(trimmed);
  const top = predictions[0];
  if (!top?.placeId) return null;
  const details = await fetchAddressDetails(top.placeId);
  if (details.latitude == null || details.longitude == null) return null;
  return details;
}

/**
 * Free-text town or ZIP → structured place: the top region prediction
 * ("(regions)" covers cities and postal codes), resolved with the address mask
 * for lat/lng + city/state/zip. Null when Places finds nothing.
 */
export async function resolveRegionFromText(query: string): Promise<AddressDetails | null> {
  const trimmed = query.trim();
  if (trimmed.length < 2) return null;
  const predictions = await fetchPlaceAutocomplete(trimmed);
  const top = predictions[0];
  if (!top?.placeId) return null;
  return fetchAddressDetails(top.placeId);
}

export async function fetchAddressDetails(placeId: string): Promise<AddressDetails> {
  const id = placeId.trim();
  if (!id) {
    throw new Error("fetchAddressDetails: placeId is required");
  }

  const apiKey = requiredPlacesKey();

  const res = await fetch(`${PLACES_DETAILS_URL_BASE}/${encodeURIComponent(id)}`, {
    method: "GET",
    headers: {
      "Content-Type": "application/json",
      "X-Goog-Api-Key": apiKey,
      // Adds `location` (lat/lng) + `addressComponents` to the region mask.
      "X-Goog-FieldMask":
        "id,formattedAddress,shortFormattedAddress,displayName,location,addressComponents",
    },
  });

  if (!res.ok) {
    const body = await res.text();
    throw new PlacesUpstreamError(res.status, body);
  }

  const data = (await res.json()) as PlaceAddressDetailsResponse;
  const parsed = parseAddressComponents(data.addressComponents ?? []);

  // Prefer the full formatted address (we want the complete street line, not
  // the trimmed short form used for service-area labels).
  const label = data.formattedAddress?.trim() || data.shortFormattedAddress?.trim() || "";

  return {
    placeId: data.id ?? id,
    formattedAddress: label,
    latitude: typeof data.location?.latitude === "number" ? data.location.latitude : null,
    longitude: typeof data.location?.longitude === "number" ? data.location.longitude : null,
    ...parsed,
  };
}
