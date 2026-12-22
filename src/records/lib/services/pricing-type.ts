export type PricingType = "flat" | "hourly" | "per_unit" | "starts_at";

export const PRICING_TYPE_OPTIONS: ReadonlyArray<{ value: PricingType; label: string }> = [
  { value: "flat", label: "Flat" },
  { value: "hourly", label: "Hourly" },
  { value: "per_unit", label: "Per Unit" },
  { value: "starts_at", label: "Starts At" },
];

export function rateUnitVisible(pricingType: PricingType): boolean {
  return pricingType === "per_unit" || pricingType === "hourly";
}

export function rateUnitOptions(pricingType: PricingType): readonly string[] {
  if (pricingType === "hourly") return ["hour"];
  if (pricingType === "per_unit") {
    return ["unit", "sq ft", "bale", "bag", "cubic yard", "linear ft", "item", "visit"];
  }
  return [];
}

export function pricingBreakdown(
  basePriceCents: number,
  pricingType: PricingType,
  unitLabel: string | null,
): { pricingType: string; rateUnit: string; unitPrice: string } {
  const dollars = `$${(basePriceCents / 100).toFixed(2)}`;
  switch (pricingType) {
    case "flat":
      return { pricingType: "Flat", rateUnit: "—", unitPrice: dollars };
    case "hourly":
      return { pricingType: "Hourly", rateUnit: "Per hour", unitPrice: `${dollars}/hour` };
    case "per_unit":
      return {
        pricingType: "Per unit",
        rateUnit: unitLabel ? `Per ${unitLabel}` : "Per unit",
        unitPrice: `${dollars}/${unitLabel ?? "unit"}`,
      };
    case "starts_at":
      return { pricingType: "Starts at", rateUnit: "—", unitPrice: `From ${dollars}` };
  }
}

export function startingFromLabel(basePriceCents: number): string {
  const dollars = (basePriceCents / 100).toFixed(2).replace(/\.00$/, "");
  return `Starting from $${dollars}`;
}

/**
 * One compact "Hourly · $45.00 per hour" / "Per unit · $10.00 per sqft" line
 * for the service edit card; collapses the old three-column pricing-type /
 * rate-unit / unit-price grid into a single muted detail line that doesn't
 * repeat the dollar figure already shown in the "Starting from" headline.
 */
export function pricingSummaryLine(
  basePriceCents: number,
  pricingType: PricingType,
  unitLabel: string | null,
): string {
  const dollars = `$${(basePriceCents / 100).toFixed(2)}`;
  switch (pricingType) {
    case "flat":
      return `Flat · ${dollars}`;
    case "hourly":
      return `Hourly · ${dollars} per hour`;
    case "per_unit":
      return `Per unit · ${dollars} per ${unitLabel ?? "unit"}`;
    case "starts_at":
      return `Starts at · ${dollars}`;
  }
}

export type PriceRowParts = {
  /** e.g. "From ": empty string when the rate is exact. */
  prefix: string;
  /** The dollar amount only, e.g. "$45". Styled distinctly (emerald, bold). */
  amount: string;
  /** e.g. " / hour", " / sq ft"; empty string for flat-rate services. */
  suffix: string;
};

/**
 * Splits a service's price into the parts needed for the storefront card's
 * price row so the dollar amount can be styled distinctly from the
 * "From "/"/ hour" framing text. `hasVariableExtras` should be true when the
 * service has add-ons or subservices that can raise the price beyond the
 * base rate shown here: in that case (or for "starts_at" pricing) the row
 * is prefixed with "From " since the displayed rate isn't the final price.
 */
export function priceRowParts(
  basePriceCents: number,
  pricingType: PricingType,
  unitLabel: string | null,
  hasVariableExtras: boolean,
): PriceRowParts {
  const dollars = (basePriceCents / 100).toFixed(basePriceCents % 100 === 0 ? 0 : 2);
  const amount = `$${dollars}`;
  const needsFromPrefix = hasVariableExtras || pricingType === "starts_at";
  const prefix = needsFromPrefix ? "From " : "";

  switch (pricingType) {
    case "hourly":
      return { prefix, amount, suffix: " / hour" };
    case "per_unit":
      return { prefix, amount, suffix: ` / ${unitLabel || "unit"}` };
    case "flat":
    case "starts_at":
    default:
      return { prefix, amount, suffix: "" };
  }
}

export function parsePriceToCents(input: string): number | null {
  if (/^\s*-/.test(input.replace(/\$/g, ""))) return null;
  const cleaned = input.replace(/[^\d.]/g, "");
  if (cleaned === "") return null;
  const dollars = Number(cleaned);
  if (!Number.isFinite(dollars) || dollars <= 0) return null;
  return Math.round(dollars * 100);
}

export function centsToInputValue(cents: number): string {
  return `$${(cents / 100).toFixed(2)}`;
}
