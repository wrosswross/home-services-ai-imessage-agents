import type { Estimate } from "@/records/lib/marketing/trade-landing";

/**
 * Short, lowercase English names for what a customer picked in a quote quiz,
 * for the text-back ("We got your quote request for house siding, driveway,
 * and deck."). Keyed by estimate line key or its prefix (`house2` -> `house`).
 * Lines that are modifiers rather than services (frequency, condition,
 * carry distance) have no entry and are left out.
 *
 * English only, like the rest of the instant quote SMS.
 */
const SHORT_LABELS: Readonly<Record<string, string>> = {
  // Pressure washing
  house: "house siding",
  drive: "driveway",
  patio: "patio",
  deck: "deck or fence",
  roof: "roof",
  // Auto detailing
  ext: "exterior wash and wax",
  int: "interior deep clean",
  full: "full detail",
  // Junk hauling
  load: "junk removal",
  heavy_mattress: "mattress",
  heavy_appliance: "appliance",
  heavy_hottub: "hot tub or piano",
  heavy_debris: "construction debris",
  // Landscaping
  mow: "lawn mowing",
  straw: "pine straw",
  mulch: "mulch",
  shrubs: "shrub trimming",
  leaves: "leaf cleanup",
  cleanup: "bed cleanup",
  aerate: "aeration",
  overseed: "overseeding",
};

function shortLabelFor(key: string): string | null {
  if (SHORT_LABELS[key]) return SHORT_LABELS[key]!;
  // `house2`, `drive3`
  const alpha = key.replace(/\d+$/, "");
  if (SHORT_LABELS[alpha]) return SHORT_LABELS[alpha]!;
  // `mow_small`, `ext_suv`
  const prefix = key.split("_")[0] ?? key;
  return SHORT_LABELS[prefix] ?? null;
}

/** True for lines that are a service (house wash), false for modifiers (frequency, carry). */
export function isServiceLineKey(key: string): boolean {
  // Every line on an owner's own list is a service (custom.ts CUSTOM_LINE_PREFIX).
  return key.startsWith("c_") || shortLabelFor(key) !== null;
}

/**
 * The services on an estimate as short labels, in quiz order, without repeats.
 * A custom quiz passes `labelFor` (customShortLabel), since its names are the owner's.
 */
export function quoteServiceLabels(
  estimate: Pick<Estimate, "lines">,
  labelFor: (key: string) => string | null = shortLabelFor,
): string[] {
  const out: string[] = [];
  for (const line of estimate.lines) {
    const label = labelFor(line.key);
    if (label && !out.includes(label)) out.push(label);
  }
  return out;
}
