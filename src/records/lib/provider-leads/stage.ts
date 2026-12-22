// Where a lead stands, worked out from what happened, the same way
// src/lib/admin/steps.ts works out an admin account's steps. Pure: the loader
// (src/lib/provider-leads/facts.ts) gathers the facts, this decides, and the
// Leads list, the funnel and the tests all share it.
//
// Rules (leads and plans build spec, Leads decisions 4 and 5):
// - New until something moves it.
// - Contacted: an outbound reply, call or text, from the owner or Vinny. A
//   logged inbound call does not count, nor does an inbound text.
// - Quoted: a quote was sent.
// - Booked: a confirmed booking, an accepted quote or a signed plan.
// - The owner can set an open stage by hand (a stage mark, like
//   AdminStepMark). The mark holds as of when it was made; real activity after
//   it can still move the lead forward.
// - Declined (with a reason), Unresponsive and Not a lead close the lead.
//   Setting an open stage again reopens it. Unresponsive reopens on its own
//   when the customer writes back. A booking, accepted quote or plan after a
//   close reopens it as Booked: the customer did book. "Lost" is never used.

export const OPEN_STAGES = ["new", "contacted", "quoted", "booked"] as const;
export type OpenStage = (typeof OPEN_STAGES)[number];

export const LEAD_OUTCOMES = ["declined", "unresponsive", "not_a_lead"] as const;
export type LeadOutcome = (typeof LEAD_OUTCOMES)[number];

/** Outcomes that count as closed leads. Not a lead is outside every count. */
export const CLOSED_COUNTED_OUTCOMES = [
  "declined",
  "unresponsive",
] as const satisfies readonly LeadOutcome[];

export const DECLINE_REASONS = ["price", "competitor", "timing", "other"] as const;
export type DeclineReason = (typeof DECLINE_REASONS)[number];

export type LeadActor = "vinny" | "owner" | "customer";

export type LeadStatus = OpenStage | LeadOutcome;

export function isOpenStage(value: string): value is OpenStage {
  return (OPEN_STAGES as readonly string[]).includes(value);
}

export function isLeadOutcome(value: string): value is LeadOutcome {
  return (LEAD_OUTCOMES as readonly string[]).includes(value);
}

/** One row of the lead's own history (ProviderLeadEvent). */
export type LeadEventFact =
  | { kind: "created"; at: Date }
  | { kind: "outbound_text" | "outbound_call"; at: Date; actor: LeadActor | null }
  | { kind: "inbound_text" | "inbound_call"; at: Date }
  | { kind: "stage_mark"; at: Date; stage: OpenStage }
  | { kind: "outcome_set"; at: Date; outcome: LeadOutcome; reason: DeclineReason | null };

/** Everything the status is worked out from. Dates are UTC instants. */
export interface LeadFacts {
  createdAt: Date;
  events: LeadEventFact[];
  /** Quotes for this person sent on or after the lead came in. */
  quotesSentAt: Date[];
  /** When a booking for this person was confirmed (not a request, not cancelled). */
  bookingsConfirmedAt: Date[];
  /** Quotes the customer accepted. */
  quotesAcceptedAt: Date[];
  /** Plans (service agreements) that started: active, paused, past due or ended. */
  plansSignedAt: Date[];
}

export interface LeadState {
  status: LeadStatus;
  /** The open stage, kept while closed so reopening knows where it was. */
  stage: OpenStage;
  /** When the lead reached its stage. */
  stageAt: Date;
  /** The stage came from the owner's mark, not from activity. */
  byHand: boolean;
  outcome: LeadOutcome | null;
  outcomeReason: DeclineReason | null;
  outcomeAt: Date | null;
  /** First time it reached Booked, while it is still Booked. */
  bookedAt: Date | null;
  /** Ever reached Quoted or Booked (the funnel's "quoted"). */
  everQuoted: boolean;
  /** Not closed and not booked: the Leads list's stage groups. */
  open: boolean;
}

const RANK: Record<OpenStage, number> = { new: 0, contacted: 1, quoted: 2, booked: 3 };

type Step =
  | { at: Date; order: number; type: "reach"; stage: OpenStage }
  | { at: Date; order: number; type: "mark"; stage: OpenStage }
  | { at: Date; order: number; type: "close"; outcome: LeadOutcome; reason: DeclineReason | null }
  | { at: Date; order: number; type: "customer_wrote" };

/**
 * At the same instant, activity applies before a person's decision, so a mark
 * or close made "now" is never undone by activity stamped the same moment.
 */
const ORDER = { reach: 0, customer_wrote: 1, mark: 2, close: 3 } as const;

function stepsOf(facts: LeadFacts): Step[] {
  const steps: Step[] = [];
  const reach = (at: Date, stage: OpenStage) =>
    steps.push({ at, order: ORDER.reach, type: "reach", stage });

  for (const event of facts.events) {
    switch (event.kind) {
      case "outbound_text":
      case "outbound_call":
        // Only the business replying counts; a customer is never "outbound".
        if (event.actor !== "customer") reach(event.at, "contacted");
        break;
      case "inbound_text":
        steps.push({ at: event.at, order: ORDER.customer_wrote, type: "customer_wrote" });
        break;
      case "inbound_call":
      case "created":
        break;
      case "stage_mark":
        steps.push({ at: event.at, order: ORDER.mark, type: "mark", stage: event.stage });
        break;
      case "outcome_set":
        steps.push({
          at: event.at,
          order: ORDER.close,
          type: "close",
          outcome: event.outcome,
          reason: event.outcome === "declined" ? event.reason : null,
        });
        break;
    }
  }
  for (const at of facts.quotesSentAt) reach(at, "quoted");
  for (const at of facts.bookingsConfirmedAt) reach(at, "booked");
  for (const at of facts.quotesAcceptedAt) reach(at, "booked");
  for (const at of facts.plansSignedAt) reach(at, "booked");

  return steps.sort((a, b) => a.at.getTime() - b.at.getTime() || a.order - b.order);
}

export function deriveLeadState(facts: LeadFacts): LeadState {
  // `as` keeps TypeScript from narrowing these to their first value: the
  // closures below reassign them.
  let stage = "new" as OpenStage;
  let stageAt = facts.createdAt;
  let byHand = false;
  let bookedAt: Date | null = null;
  let everQuoted = false;
  let outcome = null as LeadOutcome | null;
  let outcomeReason = null as DeclineReason | null;
  let outcomeAt: Date | null = null;

  const moveTo = (next: OpenStage, at: Date, hand: boolean) => {
    if (next !== stage) {
      stage = next;
      stageAt = at;
    }
    byHand = hand;
    if (next === "booked") bookedAt ??= at;
    else bookedAt = null;
    if (RANK[next] >= RANK.quoted) everQuoted = true;
  };
  const reopen = () => {
    outcome = null;
    outcomeReason = null;
    outcomeAt = null;
  };

  for (const step of stepsOf(facts)) {
    switch (step.type) {
      case "reach":
        if (step.stage === "booked" && outcome) reopen();
        // Activity only ever moves a lead forward.
        if (RANK[step.stage] > RANK[stage]) moveTo(step.stage, step.at, false);
        break;
      case "mark":
        reopen();
        moveTo(step.stage, step.at, true);
        break;
      case "close":
        outcome = step.outcome;
        outcomeReason = step.reason;
        outcomeAt = step.at;
        break;
      case "customer_wrote":
        if (outcome === "unresponsive") reopen();
        break;
    }
  }

  return {
    status: outcome ?? stage,
    stage,
    stageAt,
    byHand,
    outcome,
    outcomeReason,
    outcomeAt,
    bookedAt,
    everQuoted,
    open: outcome === null && stage !== "booked",
  };
}

/** A whole-day wait since the lead last moved, for the list's wait times. */
export function waitDays(since: Date, now: Date): number {
  return Math.max(0, Math.floor((now.getTime() - since.getTime()) / 86_400_000));
}
