import { describe, expect, it } from "vitest";

import {
  deriveLeadState,
  waitDays,
  type LeadEventFact,
  type LeadFacts,
} from "@/records/lib/provider-leads/stage";

const t = (day: number, hour = 12) => new Date(Date.UTC(2026, 10, day, hour));

function facts(over: Partial<LeadFacts> = {}): LeadFacts {
  return {
    createdAt: t(1),
    events: [],
    quotesSentAt: [],
    bookingsConfirmedAt: [],
    quotesAcceptedAt: [],
    plansSignedAt: [],
    ...over,
  };
}

const ev = (e: LeadEventFact) => e;

describe("deriveLeadState: open stages", () => {
  it("starts New", () => {
    const state = deriveLeadState(facts());
    expect(state).toMatchObject({ status: "new", stage: "new", open: true, byHand: false });
    expect(state.stageAt).toEqual(t(1));
  });

  it("an outbound text from Vinny makes it Contacted", () => {
    const state = deriveLeadState(
      facts({ events: [ev({ kind: "outbound_text", at: t(2), actor: "vinny" })] }),
    );
    expect(state).toMatchObject({ status: "contacted", stageAt: t(2) });
  });

  it("an outbound call from the owner makes it Contacted", () => {
    const state = deriveLeadState(
      facts({ events: [ev({ kind: "outbound_call", at: t(2), actor: "owner" })] }),
    );
    expect(state.status).toBe("contacted");
  });

  it("a logged inbound call does not (Kevin Brooks stays New)", () => {
    const state = deriveLeadState(
      facts({
        events: [ev({ kind: "inbound_call", at: t(2) }), ev({ kind: "inbound_text", at: t(3) })],
      }),
    );
    expect(state.status).toBe("new");
  });

  it("a sent quote makes it Quoted, even with no reply logged", () => {
    const state = deriveLeadState(facts({ quotesSentAt: [t(4)] }));
    expect(state).toMatchObject({ status: "quoted", everQuoted: true, open: true });
  });

  it.each([
    ["a confirmed booking", { bookingsConfirmedAt: [t(5)] }],
    ["an accepted quote", { quotesAcceptedAt: [t(5)] }],
    ["a signed plan", { plansSignedAt: [t(5)] }],
  ])("%s makes it Booked", (_label, over) => {
    const state = deriveLeadState(facts({ quotesSentAt: [t(4)], ...over }));
    expect(state).toMatchObject({
      status: "booked",
      bookedAt: t(5),
      open: false,
      everQuoted: true,
    });
  });

  it("activity never moves a lead backward", () => {
    const state = deriveLeadState(
      facts({
        quotesSentAt: [t(3)],
        events: [ev({ kind: "outbound_text", at: t(4), actor: "vinny" })],
      }),
    );
    expect(state).toMatchObject({ status: "quoted", stageAt: t(3) });
  });

  it("a booking without a quote still counts as quoted in the funnel", () => {
    expect(deriveLeadState(facts({ bookingsConfirmedAt: [t(2)] })).everQuoted).toBe(true);
  });
});

describe("deriveLeadState: hand marks", () => {
  it("the owner's mark sets the stage", () => {
    const state = deriveLeadState(
      facts({ events: [ev({ kind: "stage_mark", at: t(2), stage: "contacted" })] }),
    );
    expect(state).toMatchObject({ status: "contacted", byHand: true, stageAt: t(2) });
  });

  it("a mark can move a lead back, and later activity moves it forward again", () => {
    const back = deriveLeadState(
      facts({
        quotesSentAt: [t(2)],
        events: [ev({ kind: "stage_mark", at: t(3), stage: "new" })],
      }),
    );
    expect(back).toMatchObject({ status: "new", byHand: true });

    const forward = deriveLeadState(
      facts({
        quotesSentAt: [t(2), t(5)],
        events: [ev({ kind: "stage_mark", at: t(3), stage: "new" })],
      }),
    );
    expect(forward).toMatchObject({ status: "quoted", byHand: false, stageAt: t(5) });
  });

  it("a mark made at the same moment as activity wins", () => {
    const state = deriveLeadState(
      facts({
        quotesSentAt: [t(3)],
        events: [ev({ kind: "stage_mark", at: t(3), stage: "contacted" })],
      }),
    );
    expect(state.status).toBe("contacted");
  });

  it("Booked by hand sets bookedAt and marking it back clears it", () => {
    const booked = deriveLeadState(
      facts({ events: [ev({ kind: "stage_mark", at: t(2), stage: "booked" })] }),
    );
    expect(booked).toMatchObject({ status: "booked", bookedAt: t(2), open: false });
    const back = deriveLeadState(
      facts({
        events: [
          ev({ kind: "stage_mark", at: t(2), stage: "booked" }),
          ev({ kind: "stage_mark", at: t(3), stage: "quoted" }),
        ],
      }),
    );
    expect(back).toMatchObject({ status: "quoted", bookedAt: null, open: true });
  });
});

describe("deriveLeadState: outcomes", () => {
  it("Declined closes it with a reason and keeps the stage it was at", () => {
    const state = deriveLeadState(
      facts({
        quotesSentAt: [t(2)],
        events: [ev({ kind: "outcome_set", at: t(4), outcome: "declined", reason: "price" })],
      }),
    );
    expect(state).toMatchObject({
      status: "declined",
      stage: "quoted",
      outcome: "declined",
      outcomeReason: "price",
      outcomeAt: t(4),
      open: false,
    });
  });

  it("only Declined keeps a reason", () => {
    const state = deriveLeadState(
      facts({
        events: [ev({ kind: "outcome_set", at: t(4), outcome: "unresponsive", reason: "price" })],
      }),
    );
    expect(state).toMatchObject({ status: "unresponsive", outcomeReason: null });
  });

  it("setting an open stage again reopens a closed lead", () => {
    const state = deriveLeadState(
      facts({
        events: [
          ev({ kind: "outcome_set", at: t(3), outcome: "not_a_lead", reason: null }),
          ev({ kind: "stage_mark", at: t(4), stage: "contacted" }),
        ],
      }),
    );
    expect(state).toMatchObject({ status: "contacted", outcome: null, open: true });
  });

  it("Unresponsive reopens on its own when the customer writes back", () => {
    const state = deriveLeadState(
      facts({
        events: [
          ev({ kind: "outbound_text", at: t(2), actor: "vinny" }),
          ev({ kind: "outcome_set", at: t(5), outcome: "unresponsive", reason: null }),
          ev({ kind: "inbound_text", at: t(6) }),
        ],
      }),
    );
    expect(state).toMatchObject({ status: "contacted", outcome: null, open: true });
  });

  it("a text back does not reopen Declined or Not a lead", () => {
    for (const outcome of ["declined", "not_a_lead"] as const) {
      const state = deriveLeadState(
        facts({
          events: [
            ev({ kind: "outcome_set", at: t(5), outcome, reason: null }),
            ev({ kind: "inbound_text", at: t(6) }),
          ],
        }),
      );
      expect(state.status).toBe(outcome);
    }
  });

  it("a call back does not reopen Unresponsive", () => {
    const state = deriveLeadState(
      facts({
        events: [
          ev({ kind: "outcome_set", at: t(5), outcome: "unresponsive", reason: null }),
          ev({ kind: "inbound_call", at: t(6) }),
        ],
      }),
    );
    expect(state.status).toBe("unresponsive");
  });

  it("a reply sent after a close does not reopen it", () => {
    const state = deriveLeadState(
      facts({
        events: [
          ev({ kind: "outcome_set", at: t(5), outcome: "declined", reason: "timing" }),
          ev({ kind: "outbound_text", at: t(6), actor: "owner" }),
        ],
      }),
    );
    expect(state.status).toBe("declined");
  });

  it("a booking after a close reopens it as Booked", () => {
    const state = deriveLeadState(
      facts({
        events: [ev({ kind: "outcome_set", at: t(5), outcome: "declined", reason: "competitor" })],
        bookingsConfirmedAt: [t(8)],
      }),
    );
    expect(state).toMatchObject({ status: "booked", outcome: null, bookedAt: t(8) });
  });

  it("never says lost", () => {
    const state = deriveLeadState(
      facts({ events: [ev({ kind: "outcome_set", at: t(5), outcome: "declined", reason: null })] }),
    );
    expect(JSON.stringify(state)).not.toContain("lost");
  });
});

describe("waitDays", () => {
  it("counts whole days and never goes negative", () => {
    expect(waitDays(t(1), t(3, 11))).toBe(1);
    expect(waitDays(t(3), t(1))).toBe(0);
  });
});
