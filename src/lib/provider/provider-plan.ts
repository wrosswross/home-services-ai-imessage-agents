// Reads the provider's plan from public.provider_profiles (read-only). Plans
// are still FREE / GROWTH / SCALE in code; product names are Free / Lite / Pro
// (the plan catalog). plan_source = 'beta'
// is a free beta account that gets paid features.

import { Prisma } from "@prisma/client";

import { prisma } from "@/lib/prisma";

export type ProviderPlan = {
  tier: string | null;
  planSource: string | null;
};

/** Tenant-scoped plan read. A missing profile reads as the FREE default. */
export async function loadProviderPlan(tenantId: string): Promise<ProviderPlan> {
  const rows = await prisma.$queryRaw<Array<{ tier: string | null; plan_source: string | null }>>(
    Prisma.sql`
      SELECT tier::text AS tier, plan_source
      FROM public.provider_profiles
      WHERE id = ${tenantId}::uuid
      LIMIT 1
    `,
  );
  const row = rows[0];
  return { tier: row?.tier ?? "FREE", planSource: row?.plan_source ?? null };
}

/**
 * Free without beta is capped on automatic agent replies. GROWTH (Lite),
 * SCALE (Pro) and beta are unlimited. An unknown tier is treated as Free,
 * the column's default.
 */
export function planHasUnlimitedAgentReplies(plan: ProviderPlan): boolean {
  if (plan.planSource === "beta") return true;
  return plan.tier === "GROWTH" || plan.tier === "SCALE";
}
