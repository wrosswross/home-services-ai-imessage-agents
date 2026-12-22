// Village's own plan prices, for agent prompts and fallbacks. This is the one
// place this repo states them. The source of truth is PROVIDER_PLAN_CONFIG in
// the records side (src/records/lib/tier/features.ts): change both together. Billing
// links read the live prices from village (billing-link-client.ts) and only
// fall back to these.

export const LITE_PRICE_CENTS = 7900;
export const PRO_PRICE_CENTS = 14900;

/** 1999 reads "$19.99"; a whole-dollar 2500 reads "$25". */
export function usdLabel(cents: number): string {
  const dollars = cents / 100;
  return Number.isInteger(dollars) ? `$${dollars}` : `$${dollars.toFixed(2)}`;
}

export const LITE_PRICE_LABEL = usdLabel(LITE_PRICE_CENTS);
export const PRO_PRICE_LABEL = usdLabel(PRO_PRICE_CENTS);
