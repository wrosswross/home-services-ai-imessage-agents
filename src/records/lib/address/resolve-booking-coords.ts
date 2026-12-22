import {
  MissingPlacesKeyError,
  resolveAddressFromText,
} from "@/records/lib/google-places/fetch-place-details";
import { stripDuplicateAddressTail } from "@/records/lib/address/strip-duplicate-address-tail";

export type BookingAddressInput = {
  line1?: string | null;
  line2?: string | null;
  city?: string | null;
  state?: string | null;
  zip?: string | null;
  latitude?: number | null;
  longitude?: number | null;
};

export type ResolvedBookingAddress = {
  line1: string;
  line2: string | null;
  city: string;
  state: string;
  zip: string;
  latitude: number | null;
  longitude: number | null;
};

export function isUsableBookingCoord(
  latitude: number | null | undefined,
  longitude: number | null | undefined,
): latitude is number {
  return (
    typeof latitude === "number" &&
    typeof longitude === "number" &&
    Number.isFinite(latitude) &&
    Number.isFinite(longitude) &&
    !(latitude === 0 && longitude === 0)
  );
}

function clean(value: string | null | undefined): string {
  const trimmed = value?.trim() ?? "";
  if (!trimmed || trimmed === "\u2014" || trimmed === "00000") return "";
  return trimmed;
}

function addressQuery(input: BookingAddressInput): string {
  const city = clean(input.city);
  const state = clean(input.state);
  const zip = clean(input.zip);
  // Legacy rows stored a fully composed address in line 1; appending the
  // locality again produced queries Places refused to match.
  const line1 = stripDuplicateAddressTail(clean(input.line1), { city, state, zip });
  return [line1, city, state, zip].filter(Boolean).join(", ");
}

/**
 * Prefer Places coords already on the payload. If they are missing, geocode
 * the typed street so create/edit never persist the (0, 0) placeholder when
 * Google can resolve the address.
 */
export async function resolveBookingAddress(
  input: BookingAddressInput,
): Promise<ResolvedBookingAddress> {
  const line1 = clean(input.line1) || "\u2014";
  const city = clean(input.city) || "\u2014";
  const state = clean(input.state) || "\u2014";
  const zip = clean(input.zip) || "00000";
  const line2 = clean(input.line2) || null;

  const existingLat = input.latitude;
  const existingLng = input.longitude;
  // The type guard only narrows latitude. Recheck longitude so the return
  // type is number | null, not number | null | undefined.
  if (
    isUsableBookingCoord(existingLat, existingLng) &&
    typeof existingLng === "number"
  ) {
    return {
      line1,
      line2,
      city,
      state,
      zip,
      latitude: existingLat,
      longitude: existingLng,
    };
  }

  const query = addressQuery(input);
  if (query.length < 2) {
    return { line1, line2, city, state, zip, latitude: null, longitude: null };
  }

  try {
    const details = await resolveAddressFromText(query);
    if (!details || !isUsableBookingCoord(details.latitude, details.longitude)) {
      console.warn("[resolveBookingAddress] geocode failed", {
        query,
        reason: "no_match",
      });
      return { line1, line2, city, state, zip, latitude: null, longitude: null };
    }
    return {
      line1: clean(details.addressLine1) || line1,
      line2,
      city: clean(details.city) || city,
      state: clean(details.state) || state,
      zip: clean(details.zip) || zip,
      latitude: details.latitude,
      longitude: details.longitude,
    };
  } catch (error) {
    const missingKey = error instanceof MissingPlacesKeyError;
    console.warn("[resolveBookingAddress] geocode failed", {
      query,
      reason: missingKey ? "missing_api_key" : "upstream_error",
      ...(!missingKey && error instanceof Error ? { error: error.message } : {}),
    });
    return { line1, line2, city, state, zip, latitude: null, longitude: null };
  }
}

/** Booking columns are NOT NULL. Use only after resolveBookingAddress. */
export function bookingCoordOrZero(value: number | null): number {
  return value ?? 0;
}

export function bookingAddressWriteFields(resolved: ResolvedBookingAddress) {
  return {
    addressLine1: resolved.line1,
    addressLine2: resolved.line2,
    city: resolved.city,
    state: resolved.state,
    zip: resolved.zip,
    latitude: bookingCoordOrZero(resolved.latitude),
    longitude: bookingCoordOrZero(resolved.longitude),
  };
}
