import "server-only";

// The Analytics Leads tab and Vinny's funnel card (spec Leads decision 8):
// one report from the shared funnel counting (funnel.ts). Leads are counted
// by when they came in, so the window picks leads, not activity. Not a lead
// is outside every number and comes back on its own for the "Not leads" link.

import { monthToDateWindows, providerZone } from "@/records/lib/analytics/revenue";
import { analyticsRangeWindow } from "@/records/lib/analytics/range-window";
import type { AnalyticsRange } from "@/records/lib/analytics/types";
import { prisma } from "@/records/lib/prisma";
import { funnelSourceOf } from "@/records/lib/provider-leads/ad-platform";
import { loadLeadFunnel, type LeadFunnel } from "@/records/lib/provider-leads/funnel";

export interface LeadsReport {
  range: AnalyticsRange;
  /** The window leads came in, as UTC instants. `to` is exclusive. */
  from: string;
  to: string;
  funnel: Omit<LeadFunnel, "notLeads">;
  notLeads: Array<{ id: string; name: string; source: string; createdAt: string }>;
}

/**
 * The window for a range. This month and last month follow the provider's
 * zone, so "November so far" here matches the strip on Money's Leads tab.
 */
export function leadsRangeWindow(
  range: AnalyticsRange,
  timezone: string | null | undefined,
  now = new Date(),
): { from: Date; to: Date } {
  const months = monthToDateWindows(now, providerZone(timezone));
  if (range === "tm") return { from: months.current.start, to: now };
  if (range === "lm") return { from: months.prior.start, to: months.current.start };
  const window = analyticsRangeWindow(range, now);
  return { from: window.start, to: window.end };
}

export async function loadLeadsReport(
  providerProfileId: string,
  timezone: string | null | undefined,
  range: AnalyticsRange,
  now = new Date(),
): Promise<LeadsReport> {
  const window = leadsRangeWindow(range, timezone, now);
  const { notLeads, ...funnel } = await loadLeadFunnel(providerProfileId, window);

  const rows = notLeads.leadIds.length
    ? await prisma.providerLead.findMany({
        where: { providerProfileId, id: { in: notLeads.leadIds } },
        select: {
          id: true,
          source: true,
          utmSource: true,
          createdAt: true,
          customer: { select: { name: true } },
        },
        orderBy: { createdAt: "desc" },
      })
    : [];

  return {
    range,
    from: window.from.toISOString(),
    to: window.to.toISOString(),
    funnel,
    notLeads: rows.map((row) => ({
      id: row.id,
      name: row.customer.name,
      source: funnelSourceOf(row.source, row.utmSource),
      createdAt: row.createdAt.toISOString(),
    })),
  };
}
