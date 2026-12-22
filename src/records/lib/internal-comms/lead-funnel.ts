// The numbers behind Vinny's leads funnel card ("where are my leads coming
// from?"): this month so far, from the same report as the Analytics Leads
// tab and the strip on Money's Leads tab, so chat and screens agree.

import { monthToDateWindows, providerZone } from "@/records/lib/analytics/revenue";
import { contractResult, type InternalTenant } from "@/records/lib/internal-comms/route";
import { loadLeadsReport } from "@/records/lib/provider-leads/report";
import type { RouteResult } from "@/records/lib/server/route-result";

export async function getLeadFunnelForTenant(
  tenant: InternalTenant,
  now = new Date(),
): Promise<RouteResult> {
  const report = await loadLeadsReport(tenant.providerProfileId, tenant.timezone, "tm", now);
  const { funnel } = report;
  return contractResult({
    asOf: now.toISOString(),
    from: report.from,
    // "2026-11" in the provider's zone, for the card's "November so far".
    monthKey: monthToDateWindows(now, providerZone(tenant.timezone)).current.key.slice(0, 7),
    leads: funnel.leads,
    quoted: funnel.quoted,
    booked: funnel.booked,
    bookRatePercent: funnel.bookRatePercent,
    stillOpen: funnel.stillOpen,
    stillOpenValueCents: funnel.stillOpenValueCents,
    closed: funnel.closed,
    collectedCents: funnel.collectedCents,
    bySource: funnel.bySource.map((row) => ({
      source: row.source,
      leads: row.leads,
      booked: row.booked,
      closed: row.closed,
      stillOpen: row.stillOpen,
      collectedCents: row.collectedCents,
    })),
    closeReasons: funnel.closeReasons,
    notLeads: report.notLeads.length,
  });
}
