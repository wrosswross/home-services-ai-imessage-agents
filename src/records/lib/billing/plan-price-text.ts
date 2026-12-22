// Display text for Village's own plan prices and fees. Every page, prompt and
// text that states a price builds it from PROVIDER_PLAN_CONFIG through these
// helpers, so a price change is one edit in src/lib/tier/features.ts (plus the
// Stripe price ids and App Store Connect, which set what is actually charged).

import { PROVIDER_PLAN_CONFIG, SEAT_PRICE_CENTS, type ProviderPlan } from "@/records/lib/tier/features";

/** 1999 reads "$19.99"; a whole-dollar 2500 reads "$25". */
export function usdLabel(cents: number): string {
  const dollars = cents / 100;
  return Number.isInteger(dollars) ? `$${dollars}` : `$${dollars.toFixed(2)}`;
}

/** 25 basis points reads "0.25%". */
export function bpsPercentLabel(bps: number): string {
  return `${(bps / 100).toFixed(2)}%`;
}

export function planPriceLabel(plan: ProviderPlan): string {
  return usdLabel(PROVIDER_PLAN_CONFIG[plan].priceCents);
}

export function planServiceChargeLabel(plan: ProviderPlan): string {
  return bpsPercentLabel(PROVIDER_PLAN_CONFIG[plan].bookingFeeBps);
}

/** Lite is GROWTH and Pro is SCALE in code. */
export const LITE_PRICE_LABEL = planPriceLabel("GROWTH");
export const PRO_PRICE_LABEL = planPriceLabel("SCALE");
export const SEAT_PRICE_LABEL = usdLabel(SEAT_PRICE_CENTS);
