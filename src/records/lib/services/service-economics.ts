export type SubservicePricingType = "flat" | "hourly" | "per_unit" | "starts_at";

export type ServiceEconomicsInput = {
  pricingType: SubservicePricingType;
  basePriceCents: number;
  unitLabel?: string | null;
  minimumQuantity?: number | null;
  estimatedDurationMin?: number | null;
  durationPerUnitMin?: number | null;
  defaultCostCents?: number | null;
};

export type SubserviceSelection = {
  subservice: ServiceEconomicsInput;
  quantity: number;
};

export type SubserviceLine = {
  priceCents: number;
  durationMin: number;
  costCents: number | null;
  quantity: number;
  unitLabel: string | null;
};

export type JobTotals = {
  priceCents: number;
  durationMin: number;
  costCents: number | null;
};

// "dollar" = legacy margin-dollar input (profit amount); kept for the
// underlying math/back-compat but no longer offered in the UI toggle.
// "cost" = the current default; provider enters the job's material cost
// directly, and the UI derives + displays the margin percent live.
export type MarginMode = "percent" | "dollar" | "cost";

/** Minimum base price (cents) for economics to be considered configured. */
export const ECONOMICS_MIN_PRICE_CENTS = 100;

/**
 * Soft completeness check: does not gate API writes. Returns true when price
 * (and per-unit label / duration hints) are sufficient for quoting math.
 */
export function isEconomicsComplete(input: ServiceEconomicsInput): boolean {
  if (input.basePriceCents < ECONOMICS_MIN_PRICE_CENTS) return false;
  if (input.pricingType === "per_unit" && !input.unitLabel?.trim()) return false;
  if (input.pricingType === "flat" && !(input.estimatedDurationMin ?? 0)) return false;
  if (
    input.pricingType === "per_unit" &&
    !(input.durationPerUnitMin ?? 0) &&
    !(input.estimatedDurationMin ?? 0)
  ) {
    return false;
  }
  return true;
}

/** Enforces minimum quantity/hours; defaults minimum to 1 when unset. */
export function effectiveQuantity(quantity: number, minimumQuantity?: number | null): number {
  return Math.max(quantity, minimumQuantity ?? 1);
}

export function computeSubservicePrice(sub: ServiceEconomicsInput, quantity: number): number {
  const qty = effectiveQuantity(quantity, sub.minimumQuantity);

  switch (sub.pricingType) {
    case "flat":
    case "starts_at":
      return sub.basePriceCents;
    case "hourly":
    case "per_unit":
      return Math.round(sub.basePriceCents * qty);
  }
}

export function computeSubserviceDuration(sub: ServiceEconomicsInput, quantity: number): number {
  const qty = effectiveQuantity(quantity, sub.minimumQuantity);

  switch (sub.pricingType) {
    case "flat":
    case "starts_at":
      return sub.estimatedDurationMin ?? 0;
    case "hourly":
      return sub.estimatedDurationMin ?? qty * 60;
    case "per_unit":
      return (sub.estimatedDurationMin ?? 0) + (sub.durationPerUnitMin ?? 0) * qty;
  }
}

export function computeSubserviceCost(sub: ServiceEconomicsInput, quantity: number): number | null {
  if (sub.defaultCostCents == null) return null;
  const qty = effectiveQuantity(quantity, sub.minimumQuantity);
  return sub.defaultCostCents * qty;
}

export function computeSubserviceLine(
  sub: ServiceEconomicsInput,
  quantity: number,
): SubserviceLine {
  const effectiveQty = effectiveQuantity(quantity, sub.minimumQuantity);
  return {
    priceCents: computeSubservicePrice(sub, quantity),
    durationMin: computeSubserviceDuration(sub, quantity),
    costCents: computeSubserviceCost(sub, quantity),
    quantity: effectiveQty,
    unitLabel: sub.unitLabel ?? null,
  };
}

export function computeJobTotals(
  parentService: ServiceEconomicsInput,
  parentQty: number,
  subservices: SubserviceSelection[],
): JobTotals {
  const parentLine = computeSubserviceLine(parentService, parentQty);
  const subLines = subservices.map(({ subservice, quantity }) =>
    computeSubserviceLine(subservice, quantity),
  );

  const priceCents =
    parentLine.priceCents + subLines.reduce((sum, line) => sum + line.priceCents, 0);
  const durationMin =
    parentLine.durationMin + subLines.reduce((sum, line) => sum + line.durationMin, 0);

  const costParts = [parentLine.costCents, ...subLines.map((line) => line.costCents)];
  const costCents = costParts.every((cost) => cost !== null)
    ? costParts.reduce<number>((sum, cost) => sum + (cost as number), 0)
    : null;

  return { priceCents, durationMin, costCents };
}

/**
 * Derives stored cost (cents) from a margin input. Provider enters margin as
 * percentage or dollar amount; we store the implied cost for consistent display.
 */
export function deriveCostFromMargin(
  priceCents: number,
  mode: MarginMode,
  rawMargin: string,
): number | null {
  const trimmed = rawMargin.trim();
  if (trimmed === "") return null;
  const value = parseFloat(trimmed);
  if (!Number.isFinite(value) || value < 0) return null;

  if (mode === "percent") {
    const pct = Math.min(value, 100);
    return Math.round(priceCents * (1 - pct / 100));
  }
  if (mode === "cost") {
    // Direct cost entry: no clamp against priceCents, so a cost that exceeds
    // price surfaces as a (correct, if alarming) negative margin readout
    // rather than being silently capped.
    return Math.round(value * 100);
  }
  const marginCents = Math.round(value * 100);
  return Math.max(0, priceCents - marginCents);
}

/** Live margin percent for a given price/cost pair; null when not computable. */
export function marginPercentFromCost(priceCents: number, costCents: number | null): number | null {
  if (costCents === null || priceCents <= 0) return null;
  return Math.round(((priceCents - costCents) / priceCents) * 100);
}

/** Sums parent duration plus all selected subservice durations. */
export function aggregateQuoteDuration(
  parentDurationMin: number,
  subserviceDurations: number[],
): number {
  return parentDurationMin + subserviceDurations.reduce((sum, duration) => sum + duration, 0);
}
