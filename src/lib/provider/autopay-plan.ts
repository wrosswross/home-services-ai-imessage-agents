// Autopay (card on file, per-visit charges) is a Lite and Pro feature behind
// a rollout flag. Village decides both; comms mirrors them the way
// review-plan.ts mirrors review requests: AUTOPAY_ENABLED is set alongside
// Village's NEXT_PUBLIC_FLAG_AUTOPAY, and the plan comes from the stored
// provider row (beta accounts carry plan_source = 'beta').
//
// Pilot: AUTOPAY_PROVIDER_PROFILE_IDS mirrors Village's list of the
// same name. A tenant in it has the rollout while AUTOPAY_ENABLED stays off.
// The tenant id is the provider_profiles id (see the query below), so the list
// holds the same ids on both sides. The plan check still applies.

import { Prisma } from "@prisma/client";

import { env } from "@/lib/env";
import { prisma } from "@/lib/prisma";

const AUTOPAY_PLAN_TIERS = new Set(["GROWTH", "SCALE"]);

export function isAutopayRolledOut(): boolean {
  return env.AUTOPAY_ENABLED === "true";
}

/** Tenants (provider profile ids) in the autopay pilot, lowercased. */
export function autopayPilotTenantIds(): ReadonlySet<string> {
  return new Set(
    (env.AUTOPAY_PROVIDER_PROFILE_IDS ?? "")
      .split(",")
      .map((entry) => entry.trim().toLowerCase())
      .filter((entry) => entry.length > 0),
  );
}

/** The rollout gate alone for one tenant: the global flag, or the pilot list. */
export function isAutopayRolledOutForTenant(tenantId: string): boolean {
  if (isAutopayRolledOut()) return true;
  return autopayPilotTenantIds().has(tenantId.trim().toLowerCase());
}

export function planIncludesAutopay(plan: {
  tier: string | null | undefined;
  planSource: string | null | undefined;
}): boolean {
  if (plan.planSource === "beta") return true;
  return AUTOPAY_PLAN_TIERS.has(plan.tier ?? "");
}

/** Rollout (flag or pilot list) and plan, for one tenant. A missing profile is not allowed. */
export async function providerHasAutopay(tenantId: string): Promise<boolean> {
  if (!isAutopayRolledOutForTenant(tenantId)) return false;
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
  return planIncludesAutopay({ tier: row.tier, planSource: row.plan_source });
}
