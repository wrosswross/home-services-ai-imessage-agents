// Gathers the facts src/lib/provider-leads/stage.ts decides from, for many
// leads at once (a handful of queries, not one per lead).
//
// A person can have more than one lead over time (a new inquiry after a
// declined or booked one). Each lead only sees activity from when it came in
// until that person's next lead came in, so a later booking never reopens an
// older lead.

import type { Prisma } from "@/records/db/client";

import { prisma } from "@/records/lib/prisma";
import type { LeadEventFact, LeadFacts } from "@/records/lib/provider-leads/stage";

export interface LeadRow {
  id: string;
  customerId: string;
  createdAt: Date;
  bookingId: string | null;
  bookedAt: Date | null;
}

/** Booking statuses that are not a confirmed booking. */
export const UNCONFIRMED_BOOKING_STATUSES = ["quote", "requested", "cancelled"] as const;

/** Plan statuses that mean the customer signed up (not a draft or pending). */
export const SIGNED_PLAN_STATUSES = ["active", "paused", "past_due", "ended"] as const;

export interface RawLeadEvent {
  leadId: string;
  kind: string;
  actor: string | null;
  stage: string | null;
  outcome: string | null;
  outcomeReason: string | null;
  at: Date;
}

/** One ProviderLeadEvent row as a stage fact; unknown shapes are dropped. */
export function toEventFact(row: RawLeadEvent): LeadEventFact | null {
  const at = row.at;
  switch (row.kind) {
    case "created":
      return { kind: "created", at };
    case "outbound_text":
    case "outbound_call":
      return {
        kind: row.kind,
        at,
        actor: row.actor === "vinny" || row.actor === "owner" ? row.actor : null,
      };
    case "inbound_text":
    case "inbound_call":
      return { kind: row.kind, at };
    case "stage_mark":
      return row.stage === "new" ||
        row.stage === "contacted" ||
        row.stage === "quoted" ||
        row.stage === "booked"
        ? { kind: "stage_mark", at, stage: row.stage }
        : null;
    case "outcome_set":
      if (
        row.outcome !== "declined" &&
        row.outcome !== "unresponsive" &&
        row.outcome !== "not_a_lead"
      ) {
        return null;
      }
      return {
        kind: "outcome_set",
        at,
        outcome: row.outcome,
        reason:
          row.outcomeReason === "price" ||
          row.outcomeReason === "competitor" ||
          row.outcomeReason === "timing" ||
          row.outcomeReason === "other"
            ? row.outcomeReason
            : null,
      };
    default:
      return null;
  }
}

export interface CustomerActivity {
  quotes: Array<{
    customerId: string | null;
    sentAt: Date | null;
    status: string;
    respondedAt: Date | null;
  }>;
  bookings: Array<{
    id: string;
    customerId: string | null;
    status: string;
    createdAt: Date;
    updatedAt: Date;
  }>;
  plans: Array<{
    customerId: string;
    status: string;
    startedAt: Date | null;
    createdAt: Date;
  }>;
}

/**
 * Pure: split each person's activity across their leads by time window and
 * build the facts for the leads asked about. `allLeadStarts` holds every
 * lead start for these customers, so windows close at the next lead.
 */
export function assembleLeadFacts(input: {
  leads: LeadRow[];
  allLeadStarts: Array<{ customerId: string; createdAt: Date }>;
  events: RawLeadEvent[];
  activity: CustomerActivity;
}): Map<string, LeadFacts> {
  const startsByCustomer = new Map<string, number[]>();
  for (const row of input.allLeadStarts) {
    const list = startsByCustomer.get(row.customerId) ?? [];
    list.push(row.createdAt.getTime());
    startsByCustomer.set(row.customerId, list);
  }
  for (const list of startsByCustomer.values()) list.sort((a, b) => a - b);

  const eventsByLead = new Map<string, LeadEventFact[]>();
  for (const row of input.events) {
    const fact = toEventFact(row);
    if (!fact) continue;
    const list = eventsByLead.get(row.leadId) ?? [];
    list.push(fact);
    eventsByLead.set(row.leadId, list);
  }

  const out = new Map<string, LeadFacts>();
  for (const lead of input.leads) {
    const start = lead.createdAt.getTime();
    const next = (startsByCustomer.get(lead.customerId) ?? []).find((t) => t > start);
    const end = next ?? Number.POSITIVE_INFINITY;
    const inWindow = (at: Date | null): at is Date =>
      at !== null && at.getTime() >= start && at.getTime() < end;
    const mine = <T extends { customerId: string | null }>(rows: T[]) =>
      rows.filter((row) => row.customerId === lead.customerId);

    const quotes = mine(input.activity.quotes);
    const bookingsConfirmedAt: Date[] = [];
    for (const booking of input.activity.bookings) {
      if ((UNCONFIRMED_BOOKING_STATUSES as readonly string[]).includes(booking.status)) continue;
      if (booking.id === lead.bookingId) {
        // The lead's own request, confirmed later: it counts from when it was
        // confirmed, which the stored bookedAt (or the last update) records.
        bookingsConfirmedAt.push(lead.bookedAt ?? booking.updatedAt);
      } else if (booking.customerId === lead.customerId && inWindow(booking.createdAt)) {
        bookingsConfirmedAt.push(booking.createdAt);
      }
    }

    out.set(lead.id, {
      createdAt: lead.createdAt,
      events: eventsByLead.get(lead.id) ?? [],
      quotesSentAt: quotes.map((q) => q.sentAt).filter(inWindow),
      quotesAcceptedAt: quotes
        .filter((q) => q.status === "accepted")
        .map((q) => q.respondedAt ?? q.sentAt)
        .filter(inWindow),
      bookingsConfirmedAt,
      plansSignedAt: mine(input.activity.plans)
        .filter((p) => (SIGNED_PLAN_STATUSES as readonly string[]).includes(p.status))
        .map((p) => p.startedAt ?? p.createdAt)
        .filter(inWindow),
    });
  }
  return out;
}

/** Load and assemble facts for leads of one provider. */
export async function loadLeadFacts(
  providerProfileId: string,
  leads: LeadRow[],
  /** A transaction client when the caller is inside one. */
  db: Prisma.TransactionClient = prisma,
): Promise<Map<string, LeadFacts>> {
  if (leads.length === 0) return new Map();
  const customerIds = [...new Set(leads.map((l) => l.customerId))];
  const leadBookingIds = leads.map((l) => l.bookingId).filter((id): id is string => Boolean(id));

  const [allLeadStarts, events, quotes, bookings, plans] = await Promise.all([
    db.providerLead.findMany({
      where: { providerProfileId, customerId: { in: customerIds } },
      select: { customerId: true, createdAt: true },
    }),
    db.providerLeadEvent.findMany({
      where: { providerProfileId, leadId: { in: leads.map((l) => l.id) } },
      select: {
        leadId: true,
        kind: true,
        actor: true,
        stage: true,
        outcome: true,
        outcomeReason: true,
        at: true,
      },
    }),
    db.quote.findMany({
      where: { providerProfileId, customerId: { in: customerIds }, sentAt: { not: null } },
      select: { customerId: true, sentAt: true, status: true, respondedAt: true },
    }),
    db.booking.findMany({
      where: {
        providerProfileId,
        OR: [
          { customerId: { in: customerIds } },
          ...(leadBookingIds.length > 0 ? [{ id: { in: leadBookingIds } }] : []),
        ],
      },
      select: { id: true, customerId: true, status: true, createdAt: true, updatedAt: true },
    }),
    db.serviceAgreement.findMany({
      where: { providerProfileId, customerId: { in: customerIds } },
      select: { customerId: true, status: true, startedAt: true, createdAt: true },
    }),
  ]);

  return assembleLeadFacts({
    leads,
    allLeadStarts,
    events,
    activity: { quotes, bookings, plans },
  });
}
