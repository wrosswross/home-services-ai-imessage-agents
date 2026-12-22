// The leads funnel: one set of numbers for the Analytics Leads tab, the strip
// on the Leads list and the chat card . The counting lives here.
//
// Leads are counted by when they came in (a cohort): "November so far" is the
// leads that arrived in November and where each one stands now.
// - leads: every lead in the window, except Not a lead.
// - quoted: reached Quoted or Booked (a funnel, so booked leads count).
// - booked, and the book rate booked / leads as a whole percent.
// - still open: not closed and not booked, with what they're worth.
// - closed: Declined and Unresponsive only, with the reasons.
// - collected: paid invoices from these people since their lead came in,
//   under the shared collected-revenue rule (src/lib/analytics/revenue.ts).
// - Not a lead is left out of every count above and returned on its own for
//   the "Not leads" link.

import type { ProviderLeadSource } from "@/records/db/client";

import { COLLECTED_INVOICE_STATUS, isCollected, revenueCents } from "@/records/lib/analytics/revenue";
import { prisma } from "@/records/lib/prisma";
import { funnelSourceOf, type FunnelSource } from "@/records/lib/provider-leads/ad-platform";
import { loadLeadFacts } from "@/records/lib/provider-leads/facts";
import {
  DECLINE_REASONS,
  deriveLeadState,
  type DeclineReason,
  type LeadState,
} from "@/records/lib/provider-leads/stage";

export interface FunnelLead {
  id: string;
  /** Lead ads split by app (Facebook ad, Instagram ad). */
  source: FunnelSource;
  valueCents: number | null;
  state: LeadState;
  collectedCents: number;
}

export interface FunnelCounts {
  leads: number;
  quoted: number;
  booked: number;
  /** booked / leads, as a whole percent. Null with no leads. */
  bookRatePercent: number | null;
  stillOpen: number;
  stillOpenValueCents: number;
  closed: number;
  collectedCents: number;
}

export interface LeadFunnel extends FunnelCounts {
  bySource: Array<FunnelCounts & { source: FunnelSource }>;
  closeReasons: {
    declined: number;
    unresponsive: number;
    /** Declined leads by reason; "unspecified" when no reason was picked. */
    declinedBy: Record<DeclineReason | "unspecified", number>;
  };
  notLeads: { count: number; leadIds: string[] };
}

const emptyCounts = (): FunnelCounts => ({
  leads: 0,
  quoted: 0,
  booked: 0,
  bookRatePercent: null,
  stillOpen: 0,
  stillOpenValueCents: 0,
  closed: 0,
  collectedCents: 0,
});

function add(counts: FunnelCounts, lead: FunnelLead): void {
  const { state } = lead;
  counts.leads += 1;
  if (state.everQuoted) counts.quoted += 1;
  if (state.outcome === null && state.stage === "booked") counts.booked += 1;
  if (state.open) {
    counts.stillOpen += 1;
    counts.stillOpenValueCents += lead.valueCents ?? 0;
  }
  if (state.outcome === "declined" || state.outcome === "unresponsive") counts.closed += 1;
  counts.collectedCents += lead.collectedCents;
}

const withRate = <T extends FunnelCounts>(counts: T): T => ({
  ...counts,
  bookRatePercent: counts.leads > 0 ? Math.round((counts.booked / counts.leads) * 100) : null,
});

/** Pure: the funnel for leads whose state is already worked out. */
export function computeLeadFunnel(leads: FunnelLead[]): LeadFunnel {
  const totals = emptyCounts();
  const bySource = new Map<FunnelSource, FunnelCounts>();
  const declinedBy: LeadFunnel["closeReasons"]["declinedBy"] = {
    price: 0,
    competitor: 0,
    timing: 0,
    other: 0,
    unspecified: 0,
  };
  const notLeadIds: string[] = [];
  let declined = 0;
  let unresponsive = 0;

  for (const lead of leads) {
    if (lead.state.outcome === "not_a_lead") {
      notLeadIds.push(lead.id);
      continue;
    }
    add(totals, lead);
    const source = bySource.get(lead.source) ?? emptyCounts();
    add(source, lead);
    bySource.set(lead.source, source);
    if (lead.state.outcome === "declined") {
      declined += 1;
      const reason = lead.state.outcomeReason;
      declinedBy[reason && DECLINE_REASONS.includes(reason) ? reason : "unspecified"] += 1;
    }
    if (lead.state.outcome === "unresponsive") unresponsive += 1;
  }

  return {
    ...withRate(totals),
    bySource: [...bySource.entries()]
      .map(([source, counts]) => withRate({ source, ...counts }))
      .sort((a, b) => b.leads - a.leads || a.source.localeCompare(b.source)),
    closeReasons: { declined, unresponsive, declinedBy },
    notLeads: { count: notLeadIds.length, leadIds: notLeadIds },
  };
}

/**
 * Pure: each collected invoice goes to the person's latest lead that came in
 * on or before it was paid, so money is never counted twice.
 */
export function collectedByLead(
  leads: Array<{ id: string; customerId: string; createdAt: Date }>,
  invoices: Array<{
    customerId: string | null;
    status: string;
    paidAt: Date | null;
    totalCents: number;
    tipCents: number | null;
  }>,
): Map<string, number> {
  const out = new Map<string, number>();
  const byCustomer = new Map<string, Array<{ id: string; createdAt: Date }>>();
  for (const lead of leads) {
    const list = byCustomer.get(lead.customerId) ?? [];
    list.push(lead);
    byCustomer.set(lead.customerId, list);
  }
  for (const list of byCustomer.values()) {
    list.sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
  }
  for (const invoice of invoices) {
    if (!invoice.customerId || !isCollected(invoice) || !invoice.paidAt) continue;
    const paidAt = invoice.paidAt.getTime();
    const lead = byCustomer.get(invoice.customerId)?.find((l) => l.createdAt.getTime() <= paidAt);
    if (!lead) continue;
    out.set(lead.id, (out.get(lead.id) ?? 0) + revenueCents([invoice]));
  }
  return out;
}

/** A funnel lead with the attribution the ad campaign sheet groups by. */
export interface FunnelLeadWithAd extends FunnelLead {
  utmCampaign: string | null;
}

/**
 * Leads that came in during [from, to), each with its state and the money
 * collected from it: the rows behind every funnel number. `where` narrows them
 * (the ad campaign sheet reads lead ads only).
 */
export async function loadFunnelLeads(
  providerProfileId: string,
  window: { from: Date; to: Date },
  where: { source?: ProviderLeadSource } = {},
): Promise<FunnelLeadWithAd[]> {
  const leads = await prisma.providerLead.findMany({
    where: { providerProfileId, createdAt: { gte: window.from, lt: window.to }, ...where },
    select: {
      id: true,
      customerId: true,
      createdAt: true,
      bookingId: true,
      bookedAt: true,
      source: true,
      utmSource: true,
      utmCampaign: true,
      valueCents: true,
    },
  });
  if (leads.length === 0) return [];

  const customerIds = [...new Set(leads.map((l) => l.customerId))];
  const [facts, invoices, laterLeads] = await Promise.all([
    loadLeadFacts(providerProfileId, leads),
    prisma.invoice.findMany({
      where: {
        providerProfileId,
        customerId: { in: customerIds },
        status: COLLECTED_INVOICE_STATUS,
        paidAt: { gte: window.from },
      },
      select: {
        customerId: true,
        status: true,
        paidAt: true,
        totalCents: true,
        tipCents: true,
        refundedCents: true,
      },
    }),
    // A person's later lead (after the window) owns money paid after it.
    prisma.providerLead.findMany({
      where: { providerProfileId, customerId: { in: customerIds }, createdAt: { gte: window.to } },
      select: { id: true, customerId: true, createdAt: true },
    }),
  ]);
  const collected = collectedByLead([...leads, ...laterLeads], invoices);

  return leads.flatMap((lead) => {
    const leadFacts = facts.get(lead.id);
    if (!leadFacts) return [];
    return [
      {
        id: lead.id,
        source: funnelSourceOf(lead.source, lead.utmSource),
        utmCampaign: lead.utmCampaign,
        valueCents: lead.valueCents,
        state: deriveLeadState(leadFacts),
        collectedCents: collected.get(lead.id) ?? 0,
      },
    ];
  });
}

/** The funnel for leads that came in during [from, to). */
export async function loadLeadFunnel(
  providerProfileId: string,
  window: { from: Date; to: Date },
): Promise<LeadFunnel> {
  return computeLeadFunnel(await loadFunnelLeads(providerProfileId, window));
}
