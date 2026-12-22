// Review requests are a Lite and Pro feature. Mirrors Village's
// providerCanRequestReviews (src/lib/reviews/review-plan.ts there): beta
// accounts (plan_source = 'beta') get full access, GROWTH (Lite) and SCALE
// (Pro) include it, Free does not.
//
// Village also treats everyone as beta while NEXT_PUBLIC_BETA_MODE is on.
// Comms cannot see that flag; new signups get plan_source = 'beta' in that
// window, so the stored row already answers it.

import { Prisma } from "@prisma/client";

import { prisma } from "@/lib/prisma";

const REVIEW_PLAN_TIERS = new Set(["GROWTH", "SCALE"]);

export function planIncludesReviewRequests(plan: {
  tier: string | null | undefined;
  planSource: string | null | undefined;
}): boolean {
  if (plan.planSource === "beta") return true;
  return REVIEW_PLAN_TIERS.has(plan.tier ?? "");
}

/** Tenant-scoped plan check. A missing profile is not allowed. */
export async function providerCanRequestReviews(tenantId: string): Promise<boolean> {
  const rows = await prisma.$queryRaw<Array<{ tier: string | null; plan_source: string | null }>>(
    Prisma.sql`
      SELECT tier::text AS tier, plan_source
      FROM public.provider_profiles
      WHERE id = ${tenantId}::uuid
      LIMIT 1
    `,
  );
  const row = rows[0];
  if (!row) return false;
  return planIncludesReviewRequests({ tier: row.tier, planSource: row.plan_source });
}
