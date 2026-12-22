/**
 * Shared job-site address formatting for SMS, emails, and public pages.
 *
 * Parallel copy of village `src/lib/address/format-job-address.ts` (no shared
 * package between repos). Keep behavior identical when either side changes.
 *
 * Bookings / dispatches sometimes store a full Google formatted string in
 * `address_line_1` while city/state/zip are also populated. Callers that
 * naively concatenate then print city/state/zip ~4×. Strip the duplicated
 * tail from line1, then join cleanly once.
 */

export type JobAddressParts = {
  line1?: string | null;
  line2?: string | null;
  city?: string | null;
  state?: string | null;
  zip?: string | null;
};

function cleanPart(value: string | null | undefined): string | null {
  if (value == null) return null;
  const trimmed = value.trim();
  // Treat legacy em-dash placeholders as missing (\u2014).
  if (!trimmed || trimmed === "\u2014") return null;
  return trimmed;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Remove a trailing city/state/zip (and optional country) that already matches
 * the structured parts, so we can re-join without duplication.
 */
export function stripDuplicatedAddressTail(
  line1: string,
  city: string | null,
  state: string | null,
  zip: string | null,
): string {
  let street = line1.trim();
  if (!street) return street;

  // Drop trailing country labels Google often appends.
  street = street.replace(/,\s*(USA|United States|US)\s*$/i, "").trim();

  if (city && state && zip) {
    const cityRe = escapeRegExp(city);
    const stateRe = escapeRegExp(state);
    const zipRe = escapeRegExp(zip);
    const tails = [
      new RegExp(`,\\s*${cityRe}\\s*,\\s*${stateRe}\\s+${zipRe}\\s*$`, "i"),
      new RegExp(`,\\s*${cityRe}\\s*,\\s*${stateRe}\\s*,\\s*${zipRe}\\s*$`, "i"),
    ];
    for (const pattern of tails) {
      if (pattern.test(street)) {
        return street.replace(pattern, "").trim();
      }
    }
  }

  // Partial structured parts: strip any trailing fragment that matches.
  if (city && state) {
    const partial = new RegExp(
      `,\\s*${escapeRegExp(city)}\\s*,\\s*${escapeRegExp(state)}(?:\\s*,?\\s*\\d{5}(?:-\\d{4})?)?\\s*$`,
      "i",
    );
    if (partial.test(street)) {
      street = street.replace(partial, "").trim();
    }
  }

  return street;
}

/**
 * Format a job address for display / outbound messages.
 * Output shape: `line1[, line2], city, ST ZIP` with no dangling commas.
 */
export function formatJobAddress(parts: JobAddressParts): string {
  const city = cleanPart(parts.city);
  const state = cleanPart(parts.state);
  const zip = cleanPart(parts.zip);
  const line2 = cleanPart(parts.line2);
  let line1 = cleanPart(parts.line1);

  if (line1) {
    line1 = stripDuplicatedAddressTail(line1, city, state, zip);
    // If stripping emptied the street (line1 was only the locality), fall back
    // to structured parts alone below.
    if (!line1) line1 = null;
  }

  const stateZip = [state, zip].filter(Boolean).join(" ");
  const locality = [city, stateZip].filter(Boolean).join(", ");

  const out: string[] = [];
  if (line1) out.push(line1);
  if (line2 && (!line1 || !line1.toLowerCase().includes(line2.toLowerCase()))) {
    out.push(line2);
  }
  if (locality) out.push(locality);
  return out.join(", ");
}
