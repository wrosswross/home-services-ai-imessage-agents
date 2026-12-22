/**
 * Which price a plan visit is charged at.
 *
 * A renewal's yes adds a `ServiceAgreementPrice` row that starts on the new
 * season's first visit, so a visit is priced at the latest row whose
 * `effectiveFrom` is on or before the visit; with no such row, at the plan's
 * `recurringPriceCents`. That keeps last season's visits at last season's
 * price even when the new price was agreed before they were billed.
 */

export type PriceHistoryRow = {
  priceCents: number;
  effectiveFrom: Date;
};

export function priceInEffectOn(
  date: Date,
  plan: { recurringPriceCents: number; prices?: readonly PriceHistoryRow[] | null },
): number {
  let best: PriceHistoryRow | null = null;
  for (const row of plan.prices ?? []) {
    if (row.effectiveFrom.getTime() > date.getTime()) continue;
    if (!best || row.effectiveFrom.getTime() >= best.effectiveFrom.getTime()) best = row;
  }
  return best ? best.priceCents : plan.recurringPriceCents;
}
