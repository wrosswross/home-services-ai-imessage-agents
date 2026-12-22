// When Vinny nudges a quoted lead by text, and when he stops and asks the
// owner (quote nudges at 3 and 7 days,
// then "went quiet after 2 nudges: mark unresponsive or keep trying").
// Pure: lead-nudges.ts loads the inputs and acts on the answer.
//
// - Day 3 and day 7 after the quote went out, counted in the business's
//   calendar days, sent from 10 AM to 6 PM their time.
// - Any text back from the customer since the quote stops the nudges: the
//   conversation is alive and Vinny's reply path answers it.
// - Two nudges at most, none after day 30. Two calendar days after the last
//   nudge actually went out (with no reply and no nudge still due), Vinny asks
//   the owner once (lead_gone_quiet), and never marks Unresponsive himself.

import { dayKeyInTimezone } from "@/lib/inbox/needs-you-sms-digest";
import type { LeadView } from "@/lib/village/leads-client";

import type { LeadNudgeDay } from "./nudge-copy";

export const LEAD_NUDGE_DAYS: readonly LeadNudgeDay[] = [3, 7];
/** Days after the last nudge went out before Vinny asks the owner. */
export const LEAD_ASK_OWNER_AFTER_DAYS = 2;
/** No nudge goes out this long after the quote. */
export const LEAD_NUDGE_MAX_DAYS = 30;
const SEND_FROM_HOUR = 10;
const SEND_UNTIL_HOUR = 18;
const DAY_MS = 24 * 60 * 60 * 1000;

export type LeadFollowUpDecision =
  | { action: "nudge"; day: LeadNudgeDay }
  | { action: "gone_quiet"; quietDays: number; nudges: number }
  | { action: "none"; reason: string };

/** Calendar days between two instants, in the business's time zone. */
export function calendarDaysBetween(from: Date, to: Date, timezone: string): number {
  const a = Date.parse(`${dayKeyInTimezone(from, timezone)}T00:00:00Z`);
  const b = Date.parse(`${dayKeyInTimezone(to, timezone)}T00:00:00Z`);
  return Math.round((b - a) / DAY_MS);
}

export function localHour(now: Date, timezone: string): number {
  const hour = new Intl.DateTimeFormat("en-US", {
    timeZone: timezone,
    hour: "numeric",
    hourCycle: "h23",
  }).format(now);
  return Number.parseInt(hour, 10);
}

export function decideLeadFollowUp(input: {
  lead: Pick<LeadView, "open" | "stage" | "quote" | "lastCustomerAt" | "customerPhone">;
  /** When each nudge for this quote actually went out. */
  sent: ReadonlyMap<LeadNudgeDay, Date>;
  /** A lead_gone_quiet item was already raised for this quote (any status). */
  askedOwner: boolean;
  now: Date;
  timezone: string;
}): LeadFollowUpDecision {
  const { lead, sent, now, timezone } = input;
  if (!lead.open || lead.stage !== "quoted" || !lead.quote) return { action: "none", reason: "not_quoted" };
  if (lead.quote.status !== "sent" && lead.quote.status !== "viewed") {
    return { action: "none", reason: "quote_answered" };
  }
  const sentAt = new Date(lead.quote.sentAt);
  if (lead.lastCustomerAt && new Date(lead.lastCustomerAt) > sentAt) {
    return { action: "none", reason: "customer_replied" };
  }

  const days = calendarDaysBetween(sentAt, now, timezone);
  const nudgeStillDue = !sent.has(7) && days <= LEAD_NUDGE_MAX_DAYS;

  if (!nudgeStillDue) {
    const last = sent.get(7) ?? sent.get(3);
    if (!last) return { action: "none", reason: "too_old" };
    if (input.askedOwner) return { action: "none", reason: "owner_asked" };
    return calendarDaysBetween(last, now, timezone) >= LEAD_ASK_OWNER_AFTER_DAYS
      ? { action: "gone_quiet", quietDays: days, nudges: sent.size }
      : { action: "none", reason: "waiting" };
  }

  if (!lead.customerPhone) return { action: "none", reason: "no_phone" };
  const hour = localHour(now, timezone);
  if (hour < SEND_FROM_HOUR || hour >= SEND_UNTIL_HOUR) return { action: "none", reason: "outside_hours" };

  // A missed day 3 (the lead came in late, or Village was down) is not sent
  // on day 7: one nudge then, and the owner is asked after it.
  if (days >= 7) return { action: "nudge", day: 7 };
  if (days >= 3 && !sent.has(3)) return { action: "nudge", day: 3 };
  return { action: "none", reason: "waiting" };
}
