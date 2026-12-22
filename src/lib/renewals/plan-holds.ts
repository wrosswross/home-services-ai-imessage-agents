// Turns the names the owner gave ("leave out Paul, he's selling") into the
// plans to hold back. Read-only, scoped to the tenant and to seasonal plans.

import { Prisma } from "@prisma/client";

import { prisma } from "@/lib/prisma";

export type PlanHoldRequest = { customerName: string; reason: "selling" | "owner" };

export type ResolvedPlanHolds = {
  holds: Array<{ agreementId: string; reason: "selling" | "owner" }>;
  /** Names that matched no seasonal plan, or more than one customer. */
  unmatched: string[];
};

export async function resolvePlanHolds(
  tenantId: string,
  requests: readonly PlanHoldRequest[],
): Promise<ResolvedPlanHolds> {
  const holds: ResolvedPlanHolds["holds"] = [];
  const unmatched: string[] = [];
  for (const req of requests) {
    const name = req.customerName.trim().replace(/[%_]/g, "");
    if (!name) continue;
    const rows = await prisma.$queryRaw<Array<{ id: string; customer_id: string }>>(Prisma.sql`
      SELECT sa.id::text AS id, sa.customer_id::text AS customer_id
      FROM public.service_agreements sa
      JOIN public.customers c ON c.id = sa.customer_id
      WHERE sa.provider_profile_id = ${tenantId}::uuid
        AND sa.status::text IN ('active', 'paused', 'past_due')
        AND sa.season_start_month IS NOT NULL
        AND c.name ILIKE ${`%${name}%`}
      LIMIT 6
    `);
    const customers = new Set(rows.map((r) => r.customer_id));
    if (rows.length === 0 || customers.size > 1) {
      unmatched.push(req.customerName);
      continue;
    }
    for (const row of rows) holds.push({ agreementId: row.id, reason: req.reason });
  }
  return { holds, unmatched };
}
