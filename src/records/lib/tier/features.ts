import type { ProviderTier } from "@/records/db/client";
import { isBetaMode, isBetaPlanSource } from "./beta";

export type Feature =
  | "leads"
  | "quotes"
  | "invoices"
  | "calendar"
  | "crew"
  | "pnl"
  | "cofounders"
  | "storefront"
  | "messages"
  | "expenses"
  | "ledger"
  | "services"
  | "forms.lead-forms"
  | "forms.offers"
  | "analytics-advanced"
  // Catalog gates the upgrade sheets open on (billing plan, Slice A4).
  | "review-requests"
  | "calendar-invites"
  | "analytics-job"
  | "embed-calendar"
  | "data-export"
  // Card on file and per-visit autopay for service plans. Lite and Pro.
  | "autopay"
  // QuickBooks Online connection (one-way push). Pro only.
  | "quickbooks";

export type ProviderPlan = "BETA" | "FREE" | "GROWTH" | "SCALE";

export type ProviderPlanInput = {
  tier: ProviderTier;
  planSource?: string | null;
  isStudent?: boolean | null;
  studentStatusVerified?: boolean | null;
};

interface ProviderPlanConfig {
  priceCents: number;
  bookingFeeBps: number;
  maxSeats: number | null;
  monthlyEstimateCap: number | null;
  monthlyInvoiceCap: number | null;
  vinnyIncluded: number | null;
  vinnyOverageCents: number | null;
  features: readonly Feature[];
}

const FULL_FEATURES: readonly Feature[] = [
  "leads",
  "quotes",
  "invoices",
  "calendar",
  "crew",
  "pnl",
  "cofounders",
  "storefront",
  "messages",
  "expenses",
  "ledger",
  "services",
  "forms.lead-forms",
  "forms.offers",
  "analytics-advanced",
  "review-requests",
  "calendar-invites",
  "analytics-job",
  "embed-calendar",
  "data-export",
  "autopay",
  "quickbooks",
] as const;

/** Pro-only: sales proposals, analytics by job, calendar embed, bulk export, QuickBooks. */
const PRO_ONLY_FEATURES: ReadonlySet<Feature> = new Set<Feature>([
  "forms.offers",
  "analytics-job",
  "embed-calendar",
  "data-export",
  "quickbooks",
]);

const LITE_FEATURES: readonly Feature[] = FULL_FEATURES.filter(
  (feature) => !PRO_ONLY_FEATURES.has(feature),
);

// Catalog Free: quotes/invoices/calendar with caps, plus the service menu so a
// free booking page can show what the provider sells. No crew or Pro analytics.
const FREE_FEATURES: readonly Feature[] = [
  "leads",
  "quotes",
  "invoices",
  "calendar",
  "storefront",
  "messages",
  "ledger",
  "services",
] as const;

// Lead Forms, review requests, calendar invites, and autopay are Lite and Pro. Offers
// (sales proposals), analytics by job, embed, export and QuickBooks are Pro-only.

export const PROVIDER_PLAN_CONFIG: Record<ProviderPlan, ProviderPlanConfig> = {
  // Complimentary full access for planSource=beta (and while enrollment is open).
  BETA: {
    priceCents: 0,
    bookingFeeBps: 0,
    maxSeats: null,
    monthlyEstimateCap: null,
    monthlyInvoiceCap: null,
    vinnyIncluded: null,
    vinnyOverageCents: null,
    features: FULL_FEATURES,
  },
  FREE: {
    priceCents: 0,
    bookingFeeBps: 50,
    maxSeats: 0,
    monthlyEstimateCap: 10,
    monthlyInvoiceCap: 5,
    vinnyIncluded: 10,
    vinnyOverageCents: null,
    features: FREE_FEATURES,
  },
  // Lite
  GROWTH: {
    priceCents: 7900,
    bookingFeeBps: 25,
    maxSeats: 2,
    monthlyEstimateCap: null,
    monthlyInvoiceCap: null,
    vinnyIncluded: 20,
    vinnyOverageCents: 50,
    features: LITE_FEATURES,
  },
  // Pro
  SCALE: {
    priceCents: 14900,
    bookingFeeBps: 25,
    maxSeats: 5,
    monthlyEstimateCap: null,
    monthlyInvoiceCap: null,
    vinnyIncluded: 50,
    vinnyOverageCents: 50,
    features: FULL_FEATURES,
  },
};

export function resolveProviderPlan(input: ProviderPlanInput): ProviderPlan {
  if (isBetaPlanSource(input.planSource)) return "BETA";
  // Enrollment still open: treat everyone as beta so missing backfill rows
  // are not gated. Flip NEXT_PUBLIC_BETA_MODE off to start Free for new signups.
  if (isBetaMode()) return "BETA";
  if (input.tier === "SCALE") return "SCALE";
  return input.tier === "GROWTH" ? "GROWTH" : "FREE";
}

export function hasPlanFeature(plan: ProviderPlan, feature: Feature): boolean {
  return PROVIDER_PLAN_CONFIG[plan].features.includes(feature);
}

export function hasProviderPlanFeature(input: ProviderPlanInput, feature: Feature): boolean {
  return hasPlanFeature(resolveProviderPlan(input), feature);
}

export function hasFeature(tier: ProviderTier, feature: Feature): boolean {
  return hasPlanFeature(planFromTier(tier), feature);
}

export function getPlanPriceCents(plan: ProviderPlan): number {
  return PROVIDER_PLAN_CONFIG[plan].priceCents;
}

export function getPlanMaxSeats(plan: ProviderPlan): number | null {
  return PROVIDER_PLAN_CONFIG[plan].maxSeats;
}

function planFromTier(tier: ProviderTier): ProviderPlan {
  if (isBetaMode()) return "BETA";
  if (tier === "GROWTH") return "GROWTH";
  if (tier === "SCALE") return "SCALE";
  return "FREE";
}

export function getBookingFeeBps(plan: ProviderPlan): number {
  return PROVIDER_PLAN_CONFIG[plan].bookingFeeBps;
}

export function computeBookingFeeCents(plan: ProviderPlan, amountCents: number): number {
  if (amountCents <= 0) return 0;
  return Math.round((amountCents * PROVIDER_PLAN_CONFIG[plan].bookingFeeBps) / 10000);
}

/** Booking fee in cents for a provider tier (maps tier → plan → bps). */
export function bookingFeeCentsForTier(tier: ProviderTier, amountCents: number): number {
  return computeBookingFeeCents(planFromTier(tier), amountCents);
}

export function bookingFeeCentsForPlanInput(input: ProviderPlanInput, amountCents: number): number {
  return computeBookingFeeCents(resolveProviderPlan(input), amountCents);
}

export function isWithinCap(
  input: ProviderPlanInput | ProviderTier,
  resource: "estimates" | "invoices",
  currentUsage: number,
): boolean {
  const cap = getCap(input, resource);
  if (cap === null) return true;
  return currentUsage < cap;
}

export function getCap(
  input: ProviderPlanInput | ProviderTier,
  resource: "estimates" | "invoices",
): number | null {
  const plan = typeof input === "string" ? planFromTier(input) : resolveProviderPlan(input);
  const capMap = {
    estimates: "monthlyEstimateCap",
    invoices: "monthlyInvoiceCap",
  } as const;
  return PROVIDER_PLAN_CONFIG[plan][capMap[resource]];
}

export const SEAT_PRICE_CENTS = 500;
export const VINNY_OVERAGE_CENTS = 50;

export class TierForbiddenError extends Error {
  readonly status = 403 as const;
  readonly messageKey = "ApiErrors.tierForbidden";
  readonly feature: Feature;
  readonly requiredPlans: readonly ProviderPlan[];

  constructor(feature: Feature) {
    super(`Feature "${feature}" requires a higher plan tier.`);
    this.name = "TierForbiddenError";
    this.feature = feature;
    this.requiredPlans = (Object.keys(PROVIDER_PLAN_CONFIG) as ProviderPlan[]).filter((p) =>
      hasPlanFeature(p, feature),
    );
  }
}

export function requireFeature(input: ProviderPlanInput, feature: Feature): void {
  if (!hasProviderPlanFeature(input, feature)) {
    throw new TierForbiddenError(feature);
  }
}
