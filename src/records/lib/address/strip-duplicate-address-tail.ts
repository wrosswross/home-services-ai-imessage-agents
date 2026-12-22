export type AddressTailParts = {
  city?: string | null;
  state?: string | null;
  zip?: string | null;
};

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function cleanPart(value: string | null | undefined): string {
  return value?.trim() ?? "";
}

/**
 * Line 1 sometimes already holds a fully composed address. Stripping a matching
 * city/state/zip tail (repeatedly) keeps later joins from duplicating locality.
 */
export function stripDuplicateAddressTail(
  line1: string,
  parts: AddressTailParts,
): string {
  let street = line1.trim();
  if (!street) return street;

  street = street.replace(/,\s*(USA|United States|US)\s*$/i, "").trim();

  const city = cleanPart(parts.city);
  const state = cleanPart(parts.state);
  const zip = cleanPart(parts.zip);
  if (!city && !state && !zip) return street;

  const tails: RegExp[] = [];
  if (city && state && zip) {
    const cityRe = escapeRegExp(city);
    const stateRe = escapeRegExp(state);
    const zipRe = escapeRegExp(zip);
    tails.push(
      new RegExp(`,\\s*${cityRe}\\s*,\\s*${stateRe}\\s+${zipRe}\\s*$`, "i"),
      new RegExp(`,\\s*${cityRe}\\s*,\\s*${stateRe}\\s*,\\s*${zipRe}\\s*$`, "i"),
    );
  }
  if (city && state) {
    tails.push(
      new RegExp(
        `,\\s*${escapeRegExp(city)}\\s*,\\s*${escapeRegExp(state)}(?:\\s*,?\\s*\\d{5}(?:-\\d{4})?)?\\s*$`,
        "i",
      ),
    );
  }

  // A composed line can carry the locality twice; peel until stable.
  let prev = "";
  while (street !== prev) {
    prev = street;
    for (const pattern of tails) {
      if (pattern.test(street)) {
        street = street.replace(pattern, "").trim();
        break;
      }
    }
  }

  return street;
}
