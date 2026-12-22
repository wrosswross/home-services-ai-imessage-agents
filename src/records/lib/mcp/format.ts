import { formatBookingDateTimeLabel, wallClockToProviderInstant } from "@/records/lib/calendar/wall-clock";
import { resolveProviderTimeZone } from "@/records/lib/service-agreements/timezone";

/**
 * Shared MCP response formatting helpers.
 * Used by list_jobs today; reusable by customer tools later.
 */

export type McpAddressParts = {
  addressLine1?: string | null;
  addressLine2?: string | null;
  city?: string | null;
  state?: string | null;
  zip?: string | null;
};

export type McpCustomerNameParts = {
  profileFirst?: string | null;
  profileLast?: string | null;
  customerName?: string | null;
  leadName?: string | null;
};

/** Treat empty / em-dash placeholders as missing. */
function cleanPart(value: string | null | undefined): string | null {
  if (value == null) return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed === "—") return null;
  return trimmed;
}

function includesInsensitive(haystack: string, needle: string): boolean {
  return haystack.toLowerCase().includes(needle.toLowerCase());
}

/**
 * Build a single address string without triple-concat when line1 already
 * contains city/state/zip. Prefer structured parts when line1 looks like a street.
 */
export function formatMcpAddress(parts: McpAddressParts): string {
  const line1 = cleanPart(parts.addressLine1);
  const line2 = cleanPart(parts.addressLine2);
  const city = cleanPart(parts.city);
  const state = cleanPart(parts.state);
  const zip = cleanPart(parts.zip);

  const structured: string[] = [];
  if (city) structured.push(city);
  if (state) structured.push(state);
  if (zip) structured.push(zip);

  if (!line1) {
    const tail = [line2, ...structured].filter(Boolean);
    return tail.join(", ");
  }

  // If line1 already embeds matching city/state/zip substrings, don't re-append.
  const alreadyHasCity = city ? includesInsensitive(line1, city) : false;
  const alreadyHasState = state ? includesInsensitive(line1, state) : false;
  const alreadyHasZip = zip ? includesInsensitive(line1, zip) : false;
  const line1LooksFull =
    (city != null && alreadyHasCity) ||
    (state != null && alreadyHasState) ||
    (zip != null && alreadyHasZip);

  if (line1LooksFull) {
    // Keep line1 as the canonical full address; still append line2 if present
    // and not already in line1.
    const out: string[] = [line1];
    if (line2 && !includesInsensitive(line1, line2)) {
      out.push(line2);
    }
    return out.join(", ");
  }

  // Street-only (or partial) line1: append structured parts that aren't already present.
  const out: string[] = [line1];
  if (line2 && !includesInsensitive(line1, line2)) {
    out.push(line2);
  }
  if (city && !alreadyHasCity) out.push(city);
  if (state && !alreadyHasState) out.push(state);
  if (zip && !alreadyHasZip) out.push(zip);
  return out.join(", ");
}

/**
 * Strip thread-style suffixes like ` <> Something` from booking display names.
 */
export function stripThreadSuffix(name: string): string {
  // Drop from the first `<>` (with optional surrounding spaces) through end.
  return name.replace(/\s*<>\s*.*$/u, "").trim();
}

/**
 * Prefer profile name, then cleaned customerName, then lead name, then "Customer".
 */
export function formatMcpCustomerName(parts: McpCustomerNameParts): string {
  const first = cleanPart(parts.profileFirst);
  const last = cleanPart(parts.profileLast);
  if (first || last) {
    return [first, last].filter(Boolean).join(" ");
  }

  const customer = cleanPart(parts.customerName);
  if (customer) {
    const cleaned = stripThreadSuffix(customer);
    if (cleaned) return cleaned;
  }

  const lead = cleanPart(parts.leadName);
  if (lead) {
    const cleaned = stripThreadSuffix(lead);
    if (cleaned) return cleaned;
  }

  return "Customer";
}

/**
 * Job times are stored as the provider's wall-clock digits in UTC columns
 * (see src/lib/calendar/wall-clock.ts). Return the real instant plus the label
 * the dashboard shows, so AI clients never read 08:30Z as 4:30am in New York.
 */
export function formatMcpJobTime(
  stored: Date,
  timeZone: string | null | undefined,
): { scheduledAt: string; scheduledAtLocal: string } {
  const tz = resolveProviderTimeZone(timeZone);
  return {
    scheduledAt: wallClockToProviderInstant(stored, tz).toISOString(),
    scheduledAtLocal: formatBookingDateTimeLabel(stored, tz),
  };
}
