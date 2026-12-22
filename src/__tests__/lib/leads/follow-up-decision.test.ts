// When Vinny nudges a quoted lead and when he asks the owner.
import { describe, expect, it } from "vitest";

import { calendarDaysBetween, decideLeadFollowUp } from "@/lib/leads/follow-up-decision";
import type { LeadNudgeDay } from "@/lib/leads/nudge-copy";

const TZ = "America/New_York";
// Quote sent Fri Nov 21, 8:12 PM Eastern.
const SENT = "2026-11-22T01:12:00.000Z";
const at = (local: string) => new Date(`${local}-05:00`);

const lead = (extra: Record<string, unknown> = {}) => ({
  open: true,
  stage: "quoted" as const,
  customerPhone: "+14045550101",
  lastCustomerAt: null as string | null,
  quote: { id: "q1", status: "viewed", totalCents: 65000, sentAt: SENT, viewedAt: null, services: [] },
  ...extra,
});

const decide = (now: Date, sent: Array<[LeadNudgeDay, Date]> = [], askedOwner = false, l = lead()) =>
  decideLeadFollowUp({ lead: l, sent: new Map(sent), askedOwner, now, timezone: TZ });

const day3 = at("2026-11-24T10:05:00");
const day7 = at("2026-11-28T10:05:00");

describe("decideLeadFollowUp", () => {
  it("counts the business's calendar days", () => {
    expect(calendarDaysBetween(new Date(SENT), at("2026-11-24T10:00:00"), TZ)).toBe(3);
  });

  it("nudges on day 3 and day 7 at 10 AM their time, not before", () => {
    expect(decide(at("2026-11-23T15:00:00"))).toEqual({ action: "none", reason: "waiting" });
    expect(decide(at("2026-11-24T09:30:00"))).toEqual({ action: "none", reason: "outside_hours" });
    expect(decide(at("2026-11-24T10:00:00"))).toEqual({ action: "nudge", day: 3 });
    expect(decide(at("2026-11-26T11:00:00"), [[3, day3]])).toEqual({ action: "none", reason: "waiting" });
    expect(decide(at("2026-11-28T10:00:00"), [[3, day3]])).toEqual({ action: "nudge", day: 7 });
  });

  it("asks the owner once, two days after the day 7 nudge actually went out", () => {
    expect(decide(at("2026-11-29T12:00:00"), [[3, day3], [7, day7]])).toEqual({ action: "none", reason: "waiting" });
    expect(decide(at("2026-11-30T07:00:00"), [[3, day3], [7, day7]])).toEqual({
      action: "gone_quiet",
      quietDays: 9,
      nudges: 2,
    });
    expect(decide(at("2026-12-01T12:00:00"), [[3, day3], [7, day7]], true)).toEqual({
      action: "none",
      reason: "owner_asked",
    });
  });

  it("waits two days after a late day 7 nudge, even past the first week", () => {
    const late7 = at("2026-12-10T11:00:00");
    expect(decide(at("2026-12-11T12:00:00"), [[3, day3], [7, late7]])).toEqual({ action: "none", reason: "waiting" });
    expect(decide(at("2026-12-12T12:00:00"), [[3, day3], [7, late7]])).toMatchObject({ action: "gone_quiet", quietDays: 21 });
  });

  it("sends nothing after day 30, and asks the owner after the one nudge that went", () => {
    expect(decide(at("2026-12-23T11:00:00"))).toEqual({ action: "none", reason: "too_old" });
    expect(decide(at("2026-12-23T11:00:00"), [[3, day3]])).toEqual({ action: "gone_quiet", quietDays: 32, nudges: 1 });
  });

  it("stops when the customer wrote back after the quote", () => {
    const replied = lead({ lastCustomerAt: "2026-11-23T14:00:00.000Z" });
    expect(decide(at("2026-11-24T10:00:00"), [], false, replied)).toEqual({ action: "none", reason: "customer_replied" });
  });

  it("only works open quoted leads with an unanswered quote", () => {
    expect(decide(at("2026-11-24T10:00:00"), [], false, lead({ open: false }))).toMatchObject({ action: "none" });
    expect(decide(at("2026-11-24T10:00:00"), [], false, lead({ stage: "contacted" }))).toMatchObject({ action: "none" });
    const accepted = lead({ quote: { ...lead().quote, status: "accepted" } });
    expect(decide(at("2026-11-24T10:00:00"), [], false, accepted)).toEqual({ action: "none", reason: "quote_answered" });
    expect(decide(at("2026-11-24T10:00:00"), [], false, lead({ customerPhone: null }))).toEqual({ action: "none", reason: "no_phone" });
  });

  it("sends one nudge, not two, when day 3 was missed", () => {
    expect(decide(at("2026-11-28T10:00:00"))).toEqual({ action: "nudge", day: 7 });
  });
});
