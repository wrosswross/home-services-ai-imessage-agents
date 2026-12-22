import type { ProviderTier } from "@/records/db/client";
import type Stripe from "stripe";

const VALID_TIERS = ["FREE", "GROWTH", "SCALE"] as const;
type PaidTier = (typeof VALID_TIERS)[number];

export function isPaidTier(value: string | null | undefined): value is PaidTier {
  return typeof value === "string" && VALID_TIERS.includes(value as PaidTier);
}

export function getPriceIdForTier(tier: string): string | null {
  if (tier === "FREE") return process.env.STRIPE_PRICE_ID_FREE ?? null;
  if (tier === "GROWTH") return process.env.STRIPE_PRICE_ID_GROWTH ?? null;
  if (tier === "SCALE") return process.env.STRIPE_PRICE_ID_SCALE ?? null;
  return null;
}

export function getSeatPriceId(): string | null {
  return process.env.STRIPE_PRICE_ID_SEAT ?? null;
}

export function getVinnyPriceId(): string | null {
  return process.env.STRIPE_PRICE_ID_VINNY ?? null;
}

/**
 * Live Stripe prices from before a reprice. Subscribers keep the price they
 * signed up at, so their subscriptions still carry these ids after the
 * STRIPE_PRICE_ID_* env vars move to the new prices. Checkout also tags every
 * subscription with metadata.village_tier, which is checked first; this is the
 * fallback for one without it. Add the old ids here whenever prices change.
 */
const LEGACY_PRICE_TIERS: Record<string, ProviderTier> = {
  // Lite $29.99/mo and Pro $49.99/mo, Oct to Dec 2026.
  price_example_lite_monthly: "GROWTH",
  price_example_pro_monthly: "SCALE",
};

export function getTierForPriceId(priceId: string | null): ProviderTier | null {
  if (!priceId) return null;
  if (priceId === process.env.STRIPE_PRICE_ID_FREE) return "FREE";
  if (priceId === process.env.STRIPE_PRICE_ID_GROWTH) return "GROWTH";
  if (priceId === process.env.STRIPE_PRICE_ID_SCALE) return "SCALE";
  return LEGACY_PRICE_TIERS[priceId] ?? null;
}

export function resolveTierFromSubscription(
  subscription: Stripe.Subscription,
): ProviderTier | null {
  const metaTier = subscription.metadata?.village_tier;
  if (isPaidTier(metaTier)) return metaTier;

  const priceId = subscription.items.data[0]?.price?.id ?? null;
  const tierFromPrice = getTierForPriceId(priceId);
  if (tierFromPrice) return tierFromPrice;

  if (subscription.status === "active") return "GROWTH";
  return null;
}
