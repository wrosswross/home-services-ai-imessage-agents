// What the messaging side needs to know about a lead: Vinny
// answering "what's going on with Chris Patel", closing a lead in chat with
// Undo, and finding quoted leads that have gone quiet for the text nudges on
// days 3 and 7. Read-only: writes go through status.ts and text.ts.
//
// The stage is worked out here (stage.ts) rather than in comms, so the Leads
// tab, the funnel and Vinny always agree on where a lead stands.

import type { Prisma } from "@/records/db/client";

import { prisma } from "@/records/lib/prisma";
import { findCustomerByPhone } from "@/records/lib/provider-leads/capture";
import { loadLeadFacts, type LeadRow } from "@/records/lib/provider-leads/facts";
import { deriveLeadState, type LeadState } from "@/records/lib/provider-leads/stage";

import { LEAD_NUDGE_DAYS } from "@/records/lib/provider-leads/nudges";

export { LEAD_NUDGE_DAYS };
/**
 * Quotes older than this are not listed. Comms sends no nudge after day 30,
 * but a late day-7 nudge still needs its went-quiet item two days later.
 */
const FOLLOW_UP_MAX_DAYS = 40;
/** Rows read per page while looking for follow-ups, and the most read in all. */
const FOLLOW_UP_PAGE = 100;
const FOLLOW_UP_SCAN_MAX = 1000;
const HISTORY_LIMIT = 12;
const FIND_LIMIT = 5;
const FOLLOW_UP_LIMIT = 50;
const DAY_MS = 24 * 60 * 60 * 1000;

export interface CommsLeadQuote {
  id: string;
  status: string;
  totalCents: number;
  sentAt: string;
  viewedAt: string | null;
  /** Line names, top-level only, in order. */
  services: string[];
}

export interface CommsLeadHistoryItem {
  kind: string;
  actor: string | null;
  stage: string | null;
  outcome: string | null;
  outcomeReason: string | null;
  text: string | null;
  at: string;
}

export interface CommsLeadView {
  id: string;
  customerId: string;
  customerName: string;
  customerPhone: string | null;
  source: string;
  sourceDetail: string | null;
  serviceSummary: string | null;
  valueCents: number | null;
  valueKind: string;
  createdAt: string;
  status: LeadState["status"];
  stage: LeadState["stage"];
  stageAt: string;
  byHand: boolean;
  open: boolean;
  outcome: LeadState["outcome"];
  outcomeReason: LeadState["outcomeReason"];
  outcomeNote: string | null;
  outcomeAt: string | null;
  bookedAt: string | null;
  /** The latest quote sent to this person since the lead came in. */
  quote: CommsLeadQuote | null;
  /** The customer's last text or call on this lead. */
  lastCustomerAt: string | null;
  lastMove: { at: string; by: string; text: string | null } | null;
  /** Oldest first, the most recent HISTORY_LIMIT events. */
  history: CommsLeadHistoryItem[];
}

const LEAD_SELECT = {
  id: true,
  customerId: true,
  createdAt: true,
  bookingId: true,
  bookedAt: true,
  source: true,
  sourceDetail: true,
  serviceSummary: true,
  valueCents: true,
  valueKind: true,
  outcomeNote: true,
  lastMoveAt: true,
  lastMoveBy: true,
  lastMoveText: true,
  customer: { select: { name: true, phone: true } },
} satisfies Prisma.ProviderLeadSelect;

type LeadRecord = Prisma.ProviderLeadGetPayload<{ select: typeof LEAD_SELECT }>;

const iso = (d: Date | null | undefined) => (d ? d.toISOString() : null);

/** Build the views for leads of one provider (a few queries for all of them). */
export async function loadCommsLeadViews(
  providerProfileId: string,
  leads: LeadRecord[],
): Promise<CommsLeadView[]> {
  if (leads.length === 0) return [];
  const rows: LeadRow[] = leads.map((l) => ({
    id: l.id,
    customerId: l.customerId,
    createdAt: l.createdAt,
    bookingId: l.bookingId,
    bookedAt: l.bookedAt,
  }));
  const customerIds = [...new Set(leads.map((l) => l.customerId))];
  const earliest = new Date(Math.min(...leads.map((l) => l.createdAt.getTime())));

  const [facts, quotes, events] = await Promise.all([
    loadLeadFacts(providerProfileId, rows),
    prisma.quote.findMany({
      where: {
        providerProfileId,
        customerId: { in: customerIds },
        sentAt: { gte: earliest },
        status: { not: "withdrawn" },
      },
      orderBy: { sentAt: "desc" },
      select: {
        id: true,
        customerId: true,
        status: true,
        totalCents: true,
        sentAt: true,
        viewedAt: true,
        lineItems: {
          where: { parentLineItemId: null },
          orderBy: { sortOrder: "asc" },
          select: { name: true },
        },
      },
    }),
    prisma.providerLeadEvent.findMany({
      where: { providerProfileId, leadId: { in: leads.map((l) => l.id) } },
      orderBy: { at: "asc" },
      select: {
        leadId: true,
        kind: true,
        actor: true,
        stage: true,
        outcome: true,
        outcomeReason: true,
        text: true,
        at: true,
      },
    }),
  ]);

  const views: CommsLeadView[] = [];
  for (const lead of leads) {
    const fact = facts.get(lead.id);
    if (!fact) continue;
    const state = deriveLeadState(fact);
    const mine = events.filter((e) => e.leadId === lead.id);
    const quote = quotes.find(
      (q) => q.customerId === lead.customerId && q.sentAt && q.sentAt >= lead.createdAt,
    );
    const lastCustomer = [...mine]
      .reverse()
      .find((e) => e.kind === "inbound_text" || e.kind === "inbound_call");

    views.push({
      id: lead.id,
      customerId: lead.customerId,
      customerName: lead.customer.name,
      customerPhone: lead.customer.phone,
      source: lead.source,
      sourceDetail: lead.sourceDetail,
      serviceSummary: lead.serviceSummary,
      valueCents: lead.valueCents,
      valueKind: lead.valueKind,
      createdAt: lead.createdAt.toISOString(),
      status: state.status,
      stage: state.stage,
      stageAt: state.stageAt.toISOString(),
      byHand: state.byHand,
      open: state.open,
      outcome: state.outcome,
      outcomeReason: state.outcomeReason,
      outcomeNote: state.outcome ? lead.outcomeNote : null,
      outcomeAt: iso(state.outcomeAt),
      bookedAt: iso(state.bookedAt),
      quote:
        quote && quote.sentAt
          ? {
              id: quote.id,
              status: quote.status,
              totalCents: quote.totalCents,
              sentAt: quote.sentAt.toISOString(),
              viewedAt: iso(quote.viewedAt),
              services: quote.lineItems.map((li) => li.name).filter(Boolean),
            }
          : null,
      lastCustomerAt: iso(lastCustomer?.at),
      lastMove:
        lead.lastMoveAt && lead.lastMoveBy
          ? { at: lead.lastMoveAt.toISOString(), by: lead.lastMoveBy, text: lead.lastMoveText }
          : null,
      history: mine.slice(-HISTORY_LIMIT).map((e) => ({
        kind: e.kind,
        actor: e.actor,
        stage: e.stage,
        outcome: e.outcome,
        outcomeReason: e.outcomeReason,
        text: e.text,
        at: e.at.toISOString(),
      })),
    });
  }
  return views;
}

export interface FindCommsLeadsInput {
  providerProfileId: string;
  leadId?: string | null;
  customerId?: string | null;
  phone?: string | null;
  /** Part of the customer's name, any case. */
  name?: string | null;
  /** Closed leads too (Declined, Unresponsive, Not a lead). Booked ones always come back. */
  includeClosed?: boolean;
}

/** Leads Vinny is asked about, newest first. Lead-only customers are found too. */
export async function findCommsLeads(input: FindCommsLeadsInput): Promise<CommsLeadView[]> {
  const where: Prisma.ProviderLeadWhereInput = { providerProfileId: input.providerProfileId };
  if (input.leadId) {
    where.id = input.leadId;
  } else if (input.customerId) {
    where.customerId = input.customerId;
  } else if (input.phone) {
    const customer = await findCustomerByPhone(input.providerProfileId, input.phone);
    if (!customer) return [];
    where.customerId = customer.id;
  } else if (input.name?.trim()) {
    where.customer = { name: { contains: input.name.trim(), mode: "insensitive" } };
  } else {
    return [];
  }
  // A lead asked for by id always comes back, closed or not.
  if (!input.includeClosed && !input.leadId) where.outcome = null;

  const leads = await prisma.providerLead.findMany({
    where,
    orderBy: { createdAt: "desc" },
    take: FIND_LIMIT,
    select: LEAD_SELECT,
  });
  return loadCommsLeadViews(input.providerProfileId, leads);
}

/** Whole days since `from`, as of `now`. */
export function daysSince(from: Date, now: Date): number {
  return Math.floor((now.getTime() - from.getTime()) / DAY_MS);
}

/**
 * Open leads at Quoted whose quote went out at least the first nudge day ago
 * and no more than FOLLOW_UP_MAX_DAYS ago. Comms decides which nudge (if any)
 * is due: it owns what it already sent and whether the customer wrote back.
 */
export async function listLeadsForFollowUp(input: {
  providerProfileId: string;
  now?: Date;
}): Promise<CommsLeadView[]> {
  const now = input.now ?? new Date();
  const newest = new Date(now.getTime() - LEAD_NUDGE_DAYS[0] * DAY_MS);
  const oldest = new Date(now.getTime() - FOLLOW_UP_MAX_DAYS * DAY_MS);
  const where: Prisma.ProviderLeadWhereInput = {
    providerProfileId: input.providerProfileId,
    outcome: null,
    bookedAt: null,
    customer: {
      phone: { not: null },
      quotes: {
        some: {
          providerProfileId: input.providerProfileId,
          sentAt: { gte: oldest, lte: newest },
          status: { in: ["sent", "viewed"] },
        },
      },
    },
  };

  // Page through the candidates and filter each page, so older leads that are
  // not at Quoted never crowd newer ones out of the list.
  const out: CommsLeadView[] = [];
  let cursor: string | null = null;
  for (let scanned = 0; scanned < FOLLOW_UP_SCAN_MAX && out.length < FOLLOW_UP_LIMIT; ) {
    const page: LeadRecord[] = await prisma.providerLead.findMany({
      where,
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      take: FOLLOW_UP_PAGE,
      ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}),
      select: LEAD_SELECT,
    });
    if (page.length === 0) break;
    scanned += page.length;
    cursor = page[page.length - 1]!.id;
    const views = await loadCommsLeadViews(input.providerProfileId, page);
    for (const view of views) {
      if (!view.open || view.stage !== "quoted" || !view.quote) continue;
      if (view.quote.status !== "sent" && view.quote.status !== "viewed") continue;
      const sentAt = new Date(view.quote.sentAt);
      if (sentAt < oldest || sentAt > newest) continue;
      out.push(view);
      if (out.length >= FOLLOW_UP_LIMIT) break;
    }
    if (page.length < FOLLOW_UP_PAGE) break;
  }
  return out;
}
