/**
 * Beta enrollment switch.
 *
 * When NEXT_PUBLIC_BETA_MODE === "true":
 * - New provider profiles are written with planSource=beta (full Pro, no charge).
 * - resolveProviderPlan still returns BETA for everyone, so current users are
 *   not gated while enrollment is open (even before the backfill lands).
 * - Checkout stays disabled.
 *
 * Flipping the flag off stops enrolling new signups. Existing planSource=beta
 * rows keep complimentary full access. New accounts become Free.
 *
 * The NEXT_PUBLIC_ prefix lets server code and client components read the same
 * flag from a single environment variable.
 */
export function isBetaMode(): boolean {
  return process.env.NEXT_PUBLIC_BETA_MODE === "true";
}

export const PLAN_SOURCE_BETA = "beta" as const;
export const PLAN_SOURCE_STRIPE = "stripe" as const;
export const PLAN_SOURCE_APPLE = "apple" as const;

export type PlanSource =
  | typeof PLAN_SOURCE_BETA
  | typeof PLAN_SOURCE_STRIPE
  | typeof PLAN_SOURCE_APPLE;

export function isBetaPlanSource(value: string | null | undefined): boolean {
  return value === PLAN_SOURCE_BETA;
}

/**
 * Pro at no charge: everyone while enrollment is open, and beta accounts
 * permanently after it closes. Billing screens use this instead of the flag
 * alone, or a beta account would see "Free" plus upgrade buttons for features
 * it already has.
 */
export function hasComplimentaryPro(planSource: string | null | undefined): boolean {
  return isBetaMode() || isBetaPlanSource(planSource);
}

/** Fields to set on ProviderProfile create while enrollment is open. */
export function betaEnrollmentCreateData():
  | {
      planSource: typeof PLAN_SOURCE_BETA;
      grandfatheredAt: Date;
    }
  | Record<string, never> {
  if (!isBetaMode()) return {};
  return { planSource: PLAN_SOURCE_BETA, grandfatheredAt: new Date() };
}
