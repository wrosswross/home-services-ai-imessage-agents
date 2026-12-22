// Turns Village's "check with the owner first" replies into
// one specific question for the agent to ask (P5). Nothing was written when
// these come back, so the agent must not say the job is booked.

import type { JobSnapshot, RecordsErrorCode, UnusualIssue } from "@/lib/village/records-client";

const WEEKDAY = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTH = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** Stored wall-clock digits as "Wed, Nov 11 at 10am". */
export function formatWallClock(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const hour = d.getUTCHours();
  const minute = d.getUTCMinutes();
  const h12 = hour % 12 === 0 ? 12 : hour % 12;
  const time = `${h12}${minute ? `:${String(minute).padStart(2, "0")}` : ""}${hour < 12 ? "am" : "pm"}`;
  return `${WEEKDAY[d.getUTCDay()]}, ${MONTH[d.getUTCMonth()]} ${d.getUTCDate()} at ${time}`;
}

/** The likely meant time for a night start: 10pm -> 10am. */
function flipMeridiem(iso: string): string | null {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  const hour = d.getUTCHours();
  if (hour < 12) return null;
  const flipped = new Date(d.getTime() - 12 * 60 * 60 * 1000);
  return formatWallClock(flipped.toISOString()).split(" at ")[1] ?? null;
}

export function describeJobAsk(input: {
  code: RecordsErrorCode;
  issues: UnusualIssue[];
  existing: (JobSnapshot & { bookingId: string; customerName: string | null }) | null;
  timezone: string;
  /** The requested start, wall-clock digits, when the caller has it. */
  requestedAt?: string | null;
  /** "move" for an edit to an existing job; changes the wording only. */
  action?: "book" | "move";
}): string {
  const lead =
    input.action === "move"
      ? "ASK FIRST: the job was not moved and nobody was notified."
      : "ASK FIRST: nothing was booked and nobody was notified.";

  if (input.code === "possible_duplicate" && input.existing) {
    const who = input.existing.customerName ?? "This customer";
    return (
      `${lead} ${who} already has ${input.existing.serviceName} on ${formatWallClock(input.existing.scheduledAt)} ` +
      `(booking ${input.existing.bookingId}). Ask the owner one short question, e.g. ` +
      `"${who.split(" ")[0]} already has ${formatWallClock(input.existing.scheduledAt)}. Update that one instead?" ` +
      "To move it, use reschedule_calendar_invite with that bookingId. To add a second visit anyway, call again with confirmDuplicate: true."
    );
  }

  if (input.code === "fixed_time_locked") {
    return (
      `${lead} The customer picked this time themselves, so it only moves once they agree. ` +
      "Ask the customer (or have the owner ask) whether the new time works; once they agree, call again with acceptedConsent: true."
    );
  }

  const codes = new Set(input.issues.map((i) => i.code));
  const parts: string[] = [];
  if (codes.has("night")) {
    const meant = input.requestedAt ? flipMeridiem(input.requestedAt) : null;
    parts.push(meant ? `the start is at night (did they mean ${meant}?)` : "the start is at night");
  }
  if (codes.has("outside_hours")) parts.push("the start is outside their working hours");
  if (codes.has("past")) parts.push("that date has already passed");
  if (codes.has("far_future")) parts.push("that date is more than 60 days out");
  if (codes.has("long_duration")) parts.push("the job is longer than 8 hours");
  const what = parts.length > 0 ? parts.join("; ") : "something about the time looks off";
  return (
    `${lead} Check with the owner first: ${what}. Ask one short, specific question ` +
    '(e.g. "10pm is after your hours. Did you mean 10am?"). ' +
    "If they confirm the details as given, call again with confirmUnusual: true."
  );
}
