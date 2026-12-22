import { describe, expect, it } from "vitest";

import { assembleLeadFacts } from "@/records/lib/provider-leads/facts";
import { funnelSourceOf } from "@/records/lib/provider-leads/ad-platform";
import { collectedByLead, computeLeadFunnel, type FunnelLead } from "@/records/lib/provider-leads/funnel";
import { deriveLeadState, type LeadFacts } from "@/records/lib/provider-leads/stage";

const t = (day: number) => new Date(Date.UTC(2026, 10, day, 12));
const base = (): LeadFacts => ({
  createdAt: t(1),
  events: [],
  quotesSentAt: [],
  bookingsConfirmedAt: [],
  quotesAcceptedAt: [],
  plansSignedAt: [],
});

let seq = 0;
function lead(
  kind: "new" | "quoted" | "booked" | "declined" | "unresponsive" | "not_a_lead",
  over: Partial<Omit<FunnelLead, "state">> = {},
): FunnelLead {
  const f = base();
  if (kind === "quoted" || kind === "booked") f.quotesSentAt.push(t(2));
  if (kind === "booked") f.bookingsConfirmedAt.push(t(3));
  if (kind === "declined" || kind === "unresponsive" || kind === "not_a_lead") {
    f.events.push({
      kind: "outcome_set",
      at: t(4),
      outcome: kind,
      reason: kind === "declined" ? "price" : null,
    });
  }
  seq += 1;
  return {
    id: `lead-${seq}`,
    source: "instant_quote",
    valueCents: null,
    collectedCents: 0,
    ...over,
    state: deriveLeadState(f),
  };
}

describe("computeLeadFunnel", () => {
  // Ridgeline Lawn & Wash, November so far (spec section "Sample business").
  const ridgeline = (): FunnelLead[] => {
    const openValues = [
      90000, 60000, 45000, 55000, 70000, 50000, 65000, 40000, 30000, 60000, 60000,
    ];
    return [
      ...Array.from({ length: 7 }, () => lead("booked", { collectedCents: 10000 })),
      ...openValues.slice(0, 7).map((v) => lead("quoted", { valueCents: v, source: "text" })),
      ...openValues.slice(7).map((v) => lead("new", { valueCents: v, source: "booking_request" })),
      lead("declined"),
      lead("declined", { source: "text" }),
      lead("unresponsive"),
      lead("unresponsive"),
      lead("not_a_lead", { valueCents: 99900, collectedCents: 5000, source: "manual" }),
    ];
  };

  it("matches the sample business numbers", () => {
    const funnel = computeLeadFunnel(ridgeline());
    expect(funnel).toMatchObject({
      leads: 22,
      quoted: 14,
      booked: 7,
      bookRatePercent: 32,
      stillOpen: 11,
      stillOpenValueCents: 625000,
      closed: 4,
      collectedCents: 70000,
    });
    expect(funnel.closeReasons).toEqual({
      declined: 2,
      unresponsive: 2,
      declinedBy: { price: 2, competitor: 0, timing: 0, other: 0, unspecified: 0 },
    });
  });

  it("leaves Not a lead out of every count and returns it on its own", () => {
    const leads = ridgeline();
    const notLead = leads.at(-1)!;
    const funnel = computeLeadFunnel(leads);
    expect(funnel.notLeads).toEqual({ count: 1, leadIds: [notLead.id] });
    expect(funnel.bySource.find((row) => row.source === "manual")).toBeUndefined();
    const sum = (key: "leads" | "quoted" | "booked" | "closed" | "stillOpen") =>
      funnel.bySource.reduce((n, row) => n + row[key], 0);
    expect(sum("leads")).toBe(funnel.leads);
    expect(sum("quoted")).toBe(funnel.quoted);
    expect(sum("booked")).toBe(funnel.booked);
    expect(sum("closed")).toBe(funnel.closed);
    expect(sum("stillOpen")).toBe(funnel.stillOpen);
  });

  it("splits by source with its own book rate", () => {
    const funnel = computeLeadFunnel(ridgeline());
    expect(funnel.bySource.map((row) => row.source)).toEqual([
      "instant_quote",
      "text",
      "booking_request",
    ]);
    expect(funnel.bySource[0]).toMatchObject({ leads: 10, booked: 7, bookRatePercent: 70 });
    expect(funnel.bySource[1]).toMatchObject({ leads: 8, quoted: 7, stillOpen: 7, closed: 1 });
  });

  it("counts Facebook ad and Instagram ad as two sources", () => {
    const funnel = computeLeadFunnel([
      lead("booked", { source: "facebook_ad" }),
      lead("new", { source: "facebook_ad" }),
      lead("new", { source: "instagram_ad" }),
      lead("new", { source: "lead_ad" }),
    ]);
    expect(funnel.bySource.map((s) => [s.source, s.leads, s.booked])).toEqual([
      ["facebook_ad", 2, 1],
      ["instagram_ad", 1, 0],
      ["lead_ad", 1, 0],
    ]);
  });

  it("names a lead ad's source by its app", () => {
    expect(funnelSourceOf("lead_ad", "facebook")).toBe("facebook_ad");
    expect(funnelSourceOf("lead_ad", "IG")).toBe("instagram_ad");
    expect(funnelSourceOf("lead_ad", "meta")).toBe("lead_ad");
    expect(funnelSourceOf("instant_quote", "facebook")).toBe("instant_quote");
  });

  it("has no book rate without leads", () => {
    expect(computeLeadFunnel([]).bookRatePercent).toBeNull();
    expect(computeLeadFunnel([lead("not_a_lead")]).leads).toBe(0);
  });

  it("counts a declined lead with no reason as unspecified", () => {
    const f = base();
    f.events.push({ kind: "outcome_set", at: t(4), outcome: "declined", reason: null });
    const funnel = computeLeadFunnel([
      { id: "x", source: "text", valueCents: null, collectedCents: 0, state: deriveLeadState(f) },
    ]);
    expect(funnel.closeReasons.declinedBy.unspecified).toBe(1);
  });
});

describe("collectedByLead", () => {
  const paid = (customerId: string, day: number, totalCents: number, status = "paid") => ({
    customerId,
    status,
    paidAt: t(day),
    totalCents,
    tipCents: 500,
  });

  it("gives each paid invoice, with its tip, to the latest lead before it", () => {
    const leads = [
      { id: "old", customerId: "c1", createdAt: t(1) },
      { id: "new", customerId: "c1", createdAt: t(10) },
    ];
    const out = collectedByLead(leads, [
      paid("c1", 5, 10000),
      paid("c1", 12, 20000),
      paid("c1", 13, 30000, "sent"),
      paid("c2", 13, 40000),
    ]);
    expect(out.get("old")).toBe(10500);
    expect(out.get("new")).toBe(20500);
  });

  it("ignores money paid before the lead came in", () => {
    const out = collectedByLead(
      [{ id: "l", customerId: "c1", createdAt: t(10) }],
      [paid("c1", 5, 10000)],
    );
    expect(out.get("l")).toBeUndefined();
  });
});

describe("assembleLeadFacts", () => {
  const activity = {
    quotes: [
      { customerId: "c1", sentAt: t(3), status: "sent", respondedAt: null },
      { customerId: "c1", sentAt: t(12), status: "accepted", respondedAt: t(13) },
      { customerId: "c2", sentAt: t(3), status: "sent", respondedAt: null },
    ],
    bookings: [
      { id: "b-req", customerId: null, status: "accepted", createdAt: t(2), updatedAt: t(6) },
      { id: "b-old", customerId: "c1", status: "completed", createdAt: t(1), updatedAt: t(1) },
      { id: "b-req2", customerId: "c1", status: "requested", createdAt: t(4), updatedAt: t(4) },
      { id: "b-x", customerId: "c1", status: "cancelled", createdAt: t(5), updatedAt: t(5) },
    ],
    plans: [
      { customerId: "c1", status: "pending", startedAt: null, createdAt: t(5) },
      { customerId: "c1", status: "active", startedAt: t(14), createdAt: t(14) },
    ],
  };

  it("gives each lead only its own window of activity", () => {
    const facts = assembleLeadFacts({
      leads: [
        { id: "first", customerId: "c1", createdAt: t(2), bookingId: "b-req", bookedAt: null },
        { id: "second", customerId: "c1", createdAt: t(10), bookingId: null, bookedAt: null },
      ],
      allLeadStarts: [
        { customerId: "c1", createdAt: t(2) },
        { customerId: "c1", createdAt: t(10) },
      ],
      events: [
        {
          leadId: "first",
          kind: "outbound_text",
          actor: "vinny",
          stage: null,
          outcome: null,
          outcomeReason: null,
          at: t(2),
        },
        {
          leadId: "first",
          kind: "something_new",
          actor: null,
          stage: null,
          outcome: null,
          outcomeReason: null,
          at: t(2),
        },
      ],
      activity,
    });

    const first = facts.get("first")!;
    expect(first.quotesSentAt).toEqual([t(3)]);
    // Its own request, confirmed later, counts from the last update.
    expect(first.bookingsConfirmedAt).toEqual([t(6)]);
    expect(first.plansSignedAt).toEqual([]);
    expect(first.events).toHaveLength(1);

    const second = facts.get("second")!;
    expect(second.quotesSentAt).toEqual([t(12)]);
    expect(second.quotesAcceptedAt).toEqual([t(13)]);
    expect(second.plansSignedAt).toEqual([t(14)]);
    expect(second.bookingsConfirmedAt).toEqual([]);
    expect(deriveLeadState(second).status).toBe("booked");
  });

  it("uses the stored bookedAt for the lead's own confirmed request", () => {
    const facts = assembleLeadFacts({
      leads: [{ id: "l", customerId: "c9", createdAt: t(2), bookingId: "b-req", bookedAt: t(3) }],
      allLeadStarts: [{ customerId: "c9", createdAt: t(2) }],
      events: [],
      activity,
    });
    expect(facts.get("l")!.bookingsConfirmedAt).toEqual([t(3)]);
  });
});
