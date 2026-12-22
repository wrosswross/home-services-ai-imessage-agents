// What the messaging side sees about a lead, and which
// quoted leads come back for the text nudges on days 3 and 7.
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { LeadFacts } from "@/records/lib/provider-leads/stage";

const db = vi.hoisted(() => ({
  providerLead: { findMany: vi.fn() },
  quote: { findMany: vi.fn() },
  providerLeadEvent: { findMany: vi.fn() },
}));
const facts = vi.hoisted(() => ({ loadLeadFacts: vi.fn() }));
const capture = vi.hoisted(() => ({ findCustomerByPhone: vi.fn() }));

vi.mock("@/records/lib/prisma", () => ({ prisma: db }));
vi.mock("@/records/lib/provider-leads/facts", () => facts);
vi.mock("@/records/lib/provider-leads/capture", () => capture);

import { daysSince, findCommsLeads, listLeadsForFollowUp } from "@/records/lib/provider-leads/comms-view";

const P = "11111111-1111-4111-8111-111111111111";
const NOW = new Date("2026-11-26T15:00:00.000Z");
const day = (n: number) => new Date(NOW.getTime() - n * 24 * 60 * 60 * 1000);

function leadRow(
  id: string,
  customerId: string,
  createdAt: Date,
  extra: Record<string, unknown> = {},
) {
  return {
    id,
    customerId,
    createdAt,
    bookingId: null,
    bookedAt: null,
    source: "text",
    sourceDetail: null,
    serviceSummary: "Roof soft wash",
    valueCents: 65000,
    valueKind: "one_time",
    outcomeNote: null,
    lastMoveAt: null,
    lastMoveBy: null,
    lastMoveText: null,
    customer: { name: "Chris Patel", phone: "+14045550101" },
    ...extra,
  };
}

function quotedFacts(createdAt: Date, sentAt: Date): LeadFacts {
  return {
    createdAt,
    events: [{ kind: "outbound_text", at: new Date(createdAt.getTime() + 60_000), actor: "vinny" }],
    quotesSentAt: [sentAt],
    quotesAcceptedAt: [],
    bookingsConfirmedAt: [],
    plansSignedAt: [],
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  db.providerLeadEvent.findMany.mockResolvedValue([]);
});

describe("findCommsLeads", () => {
  it("returns the lead's stage, quote and history for Vinny", async () => {
    db.providerLead.findMany.mockResolvedValue([leadRow("lead-1", "c-1", day(9))]);
    facts.loadLeadFacts.mockResolvedValue(new Map([["lead-1", quotedFacts(day(9), day(9))]]));
    db.quote.findMany.mockResolvedValue([
      {
        id: "q-1",
        customerId: "c-1",
        status: "viewed",
        totalCents: 65000,
        sentAt: day(9),
        viewedAt: day(8),
        lineItems: [{ name: "Roof soft wash" }],
      },
    ]);
    db.providerLeadEvent.findMany.mockResolvedValue([
      {
        leadId: "lead-1",
        kind: "inbound_text",
        actor: "customer",
        stage: null,
        outcome: null,
        outcomeReason: null,
        text: "Roof wash?",
        at: day(9),
      },
      {
        leadId: "lead-1",
        kind: "outbound_text",
        actor: "vinny",
        stage: null,
        outcome: null,
        outcomeReason: null,
        text: "Nudged by text",
        at: day(6),
      },
    ]);

    const [view] = await findCommsLeads({ providerProfileId: P, name: "chris" });

    expect(db.providerLead.findMany.mock.calls[0]![0].where).toEqual({
      providerProfileId: P,
      customer: { name: { contains: "chris", mode: "insensitive" } },
      outcome: null,
    });
    expect(view).toMatchObject({
      id: "lead-1",
      customerName: "Chris Patel",
      status: "quoted",
      open: true,
      quote: {
        id: "q-1",
        totalCents: 65000,
        services: ["Roof soft wash"],
        viewedAt: day(8).toISOString(),
      },
      lastCustomerAt: day(9).toISOString(),
    });
    expect(view!.history.map((h) => h.kind)).toEqual(["inbound_text", "outbound_text"]);
  });

  it("finds a closed lead by id and needs something to look up", async () => {
    db.providerLead.findMany.mockResolvedValue([]);
    facts.loadLeadFacts.mockResolvedValue(new Map());
    await findCommsLeads({ providerProfileId: P, leadId: "lead-9" });
    expect(db.providerLead.findMany.mock.calls[0]![0].where).toEqual({
      providerProfileId: P,
      id: "lead-9",
    });

    expect(await findCommsLeads({ providerProfileId: P })).toEqual([]);
  });

  it("looks a phone number up through the customer", async () => {
    capture.findCustomerByPhone.mockResolvedValue(null);
    expect(await findCommsLeads({ providerProfileId: P, phone: "4045550101" })).toEqual([]);
    expect(db.providerLead.findMany).not.toHaveBeenCalled();
  });
});

describe("listLeadsForFollowUp", () => {
  it("keeps only open Quoted leads with a sent or viewed quote 3 to 30 days old", async () => {
    db.providerLead.findMany.mockResolvedValue([
      leadRow("quoted", "c-1", day(10)),
      leadRow("contacted", "c-2", day(10)),
      leadRow("accepted", "c-3", day(10)),
    ]);
    const contacted: LeadFacts = { ...quotedFacts(day(10), day(5)), quotesSentAt: [] };
    facts.loadLeadFacts.mockResolvedValue(
      new Map([
        ["quoted", quotedFacts(day(10), day(5))],
        ["contacted", contacted],
        ["accepted", quotedFacts(day(10), day(5))],
      ]),
    );
    db.quote.findMany.mockResolvedValue([
      {
        id: "q-1",
        customerId: "c-1",
        status: "sent",
        totalCents: 1,
        sentAt: day(5),
        viewedAt: null,
        lineItems: [],
      },
      {
        id: "q-3",
        customerId: "c-3",
        status: "accepted",
        totalCents: 1,
        sentAt: day(5),
        viewedAt: null,
        lineItems: [],
      },
    ]);

    const leads = await listLeadsForFollowUp({ providerProfileId: P, now: NOW });
    expect(leads.map((l) => l.id)).toEqual(["quoted"]);
    const where = db.providerLead.findMany.mock.calls[0]![0].where;
    expect(where).toMatchObject({ providerProfileId: P, outcome: null, bookedAt: null });
  });

  it("pages past older leads that are not at Quoted, so newer ones are not starved", async () => {
    const page1 = Array.from({ length: 100 }, (_, i) => leadRow(`old-${i}`, `c-old-${i}`, day(20)));
    const page2 = [leadRow("new-quoted", "c-new", day(6))];
    db.providerLead.findMany.mockResolvedValueOnce(page1).mockResolvedValueOnce(page2);
    const notQuoted: LeadFacts = { ...quotedFacts(day(20), day(5)), quotesSentAt: [] };
    facts.loadLeadFacts.mockImplementation(
      async (_p: string, rows: Array<{ id: string }>) =>
        new Map(
          rows.map((r) => [r.id, r.id === "new-quoted" ? quotedFacts(day(6), day(5)) : notQuoted]),
        ),
    );
    db.quote.findMany.mockResolvedValue([
      {
        id: "q-new",
        customerId: "c-new",
        status: "sent",
        totalCents: 1,
        sentAt: day(5),
        viewedAt: null,
        lineItems: [],
      },
    ]);
    const leads = await listLeadsForFollowUp({ providerProfileId: P, now: NOW });
    expect(leads.map((l) => l.id)).toEqual(["new-quoted"]);
    expect(db.providerLead.findMany.mock.calls[1]![0]).toMatchObject({
      cursor: { id: "old-99" },
      skip: 1,
    });
  });

  it("keeps a quote up to 40 days old, so a late nudge still gets its went-quiet item", async () => {
    db.providerLead.findMany.mockResolvedValue([leadRow("late", "c-1", day(40))]);
    facts.loadLeadFacts.mockResolvedValue(new Map([["late", quotedFacts(day(40), day(38))]]));
    db.quote.findMany.mockResolvedValue([
      {
        id: "q",
        customerId: "c-1",
        status: "viewed",
        totalCents: 1,
        sentAt: day(38),
        viewedAt: null,
        lineItems: [],
      },
    ]);
    expect(
      (await listLeadsForFollowUp({ providerProfileId: P, now: NOW })).map((l) => l.id),
    ).toEqual(["late"]);
  });

  it("counts whole days", () => {
    expect(daysSince(day(3), NOW)).toBe(3);
    expect(daysSince(new Date(day(3).getTime() + 1000), NOW)).toBe(2);
  });
});
