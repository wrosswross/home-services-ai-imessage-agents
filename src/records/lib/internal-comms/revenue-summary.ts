// The numbers behind Vinny's "how's business this month" metric card, from
// the same shared definitions Analytics uses (src/lib/analytics/revenue.ts),
// so chat and screens never disagree.

import { getRevenueSnapshot } from "@/records/lib/analytics/revenue";
import { contractResult, type InternalTenant } from "@/records/lib/internal-comms/route";
import type { RouteResult } from "@/records/lib/server/route-result";

export async function getRevenueSummaryForTenant(
  tenant: InternalTenant,
  now = new Date(),
): Promise<RouteResult> {
  const snapshot = await getRevenueSnapshot(tenant.providerProfileId, tenant.timezone, now);
  return contractResult({ ...snapshot, asOf: now.toISOString() });
}
