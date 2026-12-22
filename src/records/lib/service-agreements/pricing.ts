import type { AgreementPricing } from "./types";

/**
 * Price for a 1-based visit index on a standing agreement.
 * Visit 1 uses firstVisitPriceCents when set; otherwise recurringPriceCents.
 */
export function priceForVisit(agreement: AgreementPricing, visitIndex: number): number {
  if (visitIndex < 1) {
    throw new RangeError("visitIndex must be >= 1");
  }
  if (visitIndex === 1 && agreement.firstVisitPriceCents != null) {
    return agreement.firstVisitPriceCents;
  }
  return agreement.recurringPriceCents;
}

/** Convenience wrapper used by invoice-on-complete. */
export function resolveVisitPriceCents(input: {
  visitIndex: number;
  recurringPriceCents: number;
  firstVisitPriceCents?: number | null;
}): number {
  return priceForVisit(
    {
      recurringPriceCents: input.recurringPriceCents,
      firstVisitPriceCents: input.firstVisitPriceCents ?? null,
    },
    input.visitIndex,
  );
}
