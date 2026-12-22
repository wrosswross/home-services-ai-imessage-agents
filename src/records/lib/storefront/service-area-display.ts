export type ServiceLocationDisplay = {
  label: string;
};

/** First segment before comma: drops state, zip, and country from Places labels. */
export function simplifyLocationLabel(label: string): string {
  const [primary] = label.split(",").map((part) => part.trim());
  return primary || label.trim();
}

export function formatServiceAreaCities(
  locations: ServiceLocationDisplay[],
  radiusMiles: number | null,
): string | null {
  if (locations.length === 0) return null;
  const cities = locations.map((loc) => simplifyLocationLabel(loc.label));
  const joined = cities.join(", ");
  if (radiusMiles != null && radiusMiles > 0) {
    return `${joined} +${radiusMiles} mi`;
  }
  return joined;
}

export function formatServiceAreaLine(
  locations: ServiceLocationDisplay[],
  radiusMiles: number | null,
): string | null {
  if (locations.length === 0) return null;
  const labels = locations.map((l) => l.label).join(", ");
  if (radiusMiles != null && radiusMiles > 0) {
    return `${labels} + ${radiusMiles} mi`;
  }
  return labels;
}

export function formatServesPill(
  locations: ServiceLocationDisplay[],
  radiusMiles: number | null,
): string | null {
  const line = formatServiceAreaLine(locations, radiusMiles);
  if (!line) return null;
  return `Serves ${line}`;
}

/**
 * Chip-safe service area text. Caps displayed area names to 2 (joined with
 * " · ") and appends an ellipsis when more exist, then appends "+N mi"
 * *outside* the truncation so the radius suffix is never lost; e.g.
 * "Buckhead · Brookhaven… +10 mi". A CSS `text-overflow: ellipsis` backstop
 * on the chip still protects against any single very-long area name.
 */
export function formatServiceAreaChipText(
  locations: ServiceLocationDisplay[],
  radiusMiles: number | null,
): string | null {
  if (locations.length === 0) return null;
  const names = locations.map((loc) => simplifyLocationLabel(loc.label));
  const shown = names.slice(0, 2).join(" · ");
  const ellipsis = names.length > 2 ? "…" : "";
  const suffix = radiusMiles != null && radiusMiles > 0 ? ` +${radiusMiles} mi` : "";
  return `${shown}${ellipsis}${suffix}`;
}
