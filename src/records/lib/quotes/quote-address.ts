import { formatJobAddress } from "@/records/lib/address/format-job-address";
import { stripDuplicateAddressTail } from "@/records/lib/address/strip-duplicate-address-tail";
import {
  isUsableBookingCoord,
  resolveBookingAddress,
} from "@/records/lib/address/resolve-booking-coords";

const PLACEHOLDER = /^(?:tbd|n\/a|\u2014|-|00000)$/i;

export type QuoteAddressParts = {
  addressLine1?: string | null;
  addressLine2?: string | null;
  city?: string | null;
  state?: string | null;
  zip?: string | null;
  latitude?: unknown;
  longitude?: unknown;
  customerAddress?: string | null;
};

export type ResolvedQuoteBookingAddress = {
  addressLine1: string;
  addressLine2: string | null;
  city: string;
  state: string;
  zip: string;
  latitude: number;
  longitude: number;
};

function cleanPart(value: string | null | undefined): string {
  const trimmed = value?.trim() ?? "";
  if (!trimmed || PLACEHOLDER.test(trimmed)) return "";
  return trimmed;
}

function asFiniteNumber(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim()) {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  if (value != null && typeof value === "object" && "toNumber" in value) {
    const parsed = (value as { toNumber: () => number }).toNumber();
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

export function structuredAddressFromParts(source?: QuoteAddressParts | null): {
  addressLine1: string;
  city: string;
  state: string;
  zip: string;
  latitude?: number;
  longitude?: number;
} {
  const latitude = asFiniteNumber(source?.latitude);
  const longitude = asFiniteNumber(source?.longitude);
  const city = cleanPart(source?.city) || "";
  const state = cleanPart(source?.state) || "";
  const zip = cleanPart(source?.zip) || "";
  const rawLine1 = cleanPart(source?.addressLine1) || cleanPart(source?.customerAddress) || "";
  return {
    addressLine1: stripDuplicateAddressTail(rawLine1, { city, state, zip }),
    city,
    state,
    zip,
    ...(latitude != null ? { latitude } : {}),
    ...(longitude != null ? { longitude } : {}),
  };
}

export function composeQuoteCustomerAddress(
  parts: Pick<QuoteAddressParts, "addressLine1" | "addressLine2" | "city" | "state" | "zip">,
): string | null {
  const formatted = formatJobAddress({
    line1: cleanPart(parts.addressLine1) || null,
    line2: cleanPart(parts.addressLine2) || null,
    city: cleanPart(parts.city) || null,
    state: cleanPart(parts.state) || null,
    zip: cleanPart(parts.zip) || null,
  });
  return formatted.length > 0 ? formatted : null;
}

export function isCompleteQuoteAddress(parts: QuoteAddressParts): boolean {
  const latitude = asFiniteNumber(parts.latitude);
  const longitude = asFiniteNumber(parts.longitude);
  return (
    Boolean(cleanPart(parts.addressLine1)) &&
    Boolean(cleanPart(parts.city)) &&
    Boolean(cleanPart(parts.state)) &&
    Boolean(cleanPart(parts.zip)) &&
    isUsableBookingCoord(latitude, longitude)
  );
}

export function quoteAddressWriteFields(parts: QuoteAddressParts): {
  addressLine1: string | null;
  addressLine2: string | null;
  city: string | null;
  state: string | null;
  zip: string | null;
  latitude: number | null;
  longitude: number | null;
  customerAddress: string | null;
} {
  const city = cleanPart(parts.city) || null;
  const state = cleanPart(parts.state) || null;
  const zip = cleanPart(parts.zip) || null;
  const addressLine1 =
    stripDuplicateAddressTail(cleanPart(parts.addressLine1), { city, state, zip }) ||
    null;
  const addressLine2 = cleanPart(parts.addressLine2) || null;
  const latitude = asFiniteNumber(parts.latitude);
  const longitude = asFiniteNumber(parts.longitude);
  const usable = isUsableBookingCoord(latitude, longitude);
  return {
    addressLine1,
    addressLine2,
    city,
    state,
    zip,
    latitude: usable ? latitude : null,
    longitude: usable ? longitude : null,
    customerAddress:
      composeQuoteCustomerAddress({ addressLine1, addressLine2, city, state, zip }) ??
      (cleanPart(parts.customerAddress) || null),
  };
}

function asBookingAddress(parts: QuoteAddressParts): ResolvedQuoteBookingAddress | null {
  const latitude = asFiniteNumber(parts.latitude);
  const longitude = asFiniteNumber(parts.longitude);
  if (
    !cleanPart(parts.addressLine1) ||
    !cleanPart(parts.city) ||
    !cleanPart(parts.state) ||
    !cleanPart(parts.zip) ||
    !isUsableBookingCoord(latitude, longitude) ||
    typeof longitude !== "number"
  ) {
    return null;
  }
  const city = cleanPart(parts.city);
  const state = cleanPart(parts.state);
  const zip = cleanPart(parts.zip);
  return {
    addressLine1: stripDuplicateAddressTail(cleanPart(parts.addressLine1), {
      city,
      state,
      zip,
    }),
    addressLine2: cleanPart(parts.addressLine2) || null,
    city,
    state,
    zip,
    latitude,
    longitude,
  };
}

/**
 * Prefer a complete override, then the quote's structured fields, then geocode
 * the leftover free-text line. Never invent TBD / 0,0.
 */
export async function resolveQuoteAddressForBooking(
  quote: QuoteAddressParts,
  override?: QuoteAddressParts | null,
): Promise<
  { ok: true; address: ResolvedQuoteBookingAddress } | { ok: false; error: string; code: string }
> {
  const fromOverride = override ? asBookingAddress(override) : null;
  if (fromOverride) return { ok: true, address: fromOverride };

  const fromQuote = asBookingAddress(quote);
  if (fromQuote) return { ok: true, address: fromQuote };

  const queryLine =
    cleanPart(quote.addressLine1) ||
    cleanPart(quote.customerAddress) ||
    cleanPart(override?.addressLine1) ||
    cleanPart(override?.customerAddress);
  if (!queryLine) {
    return {
      ok: false,
      error: "Add a confirmed job address before creating this job.",
      code: "needs_input",
    };
  }

  const resolved = await resolveBookingAddress({
    line1: queryLine,
    line2: cleanPart(quote.addressLine2) || cleanPart(override?.addressLine2) || null,
    city: cleanPart(quote.city) || cleanPart(override?.city) || null,
    state: cleanPart(quote.state) || cleanPart(override?.state) || null,
    zip: cleanPart(quote.zip) || cleanPart(override?.zip) || null,
    latitude: asFiniteNumber(quote.latitude) ?? asFiniteNumber(override?.latitude),
    longitude: asFiniteNumber(quote.longitude) ?? asFiniteNumber(override?.longitude),
  });

  if (
    !isUsableBookingCoord(resolved.latitude, resolved.longitude) ||
    typeof resolved.longitude !== "number" ||
    !cleanPart(resolved.city) ||
    !cleanPart(resolved.state) ||
    !cleanPart(resolved.zip)
  ) {
    return {
      ok: false,
      error: "Could not confirm this job address. Pick it from Places and try again.",
      code: "needs_input",
    };
  }

  return {
    ok: true,
    address: {
      addressLine1: stripDuplicateAddressTail(resolved.line1, {
        city: resolved.city,
        state: resolved.state,
        zip: resolved.zip,
      }),
      addressLine2: resolved.line2,
      city: resolved.city,
      state: resolved.state,
      zip: resolved.zip,
      latitude: resolved.latitude,
      longitude: resolved.longitude,
    },
  };
}

export const QUOTE_SEND_ADDRESS_ERROR = "Add a confirmed job address before sending this quote.";
