import { createTool } from "@inngest/agent-kit";
import { z } from "zod";

import {
  clearPendingConfirm,
  loadPendingConfirm,
  ownerRepliedSince,
  SAME_TURN_REFUSAL,
  savePendingConfirm,
} from "@/lib/confirm/owner-confirmation";
import { requireCtx } from "@/lib/context";
import type { Ctx } from "@/lib/resolver";
import { isVillageCallError, type VillageCallError } from "@/lib/village/booking-page-client";
import {
  addTimeOff,
  fetchTimeOff,
  removeTimeOff,
  type TimeOffAdded,
  type TimeOffRange,
  type TimeOffRemoved,
} from "@/lib/village/time-off-client";

// One-off days off and vacations over text. Village blocks the dates (the same
// rows as "day off" in the app's hours screen), so the booking page stops
// offering them. Weekly hours stay as they are: that is update_availability.
//
// Same two-step contract as booking page edits (run-page-change.ts): the
// preview is kept in this chat's facts, the save uses those dates rather than
// the model's input, and it is refused until the owner has replied.

export const PENDING_TIME_OFF_KEY = "pending_time_off";

type PendingTimeOff = { action: "add" | "remove"; startDate: string; endDate: string };

const DATE = /^\d{4}-\d{2}-\d{2}$/;

const dayFormat = new Intl.DateTimeFormat("en-US", {
  weekday: "long",
  month: "long",
  day: "numeric",
  year: "numeric",
  timeZone: "UTC",
});

/** "2026-11-19" -> "Thursday, November 19, 2026". The date is not shifted. */
export function formatTimeOffDay(date: string): string {
  const parsed = new Date(`${date}T00:00:00.000Z`);
  return Number.isNaN(parsed.getTime()) ? date : dayFormat.format(parsed);
}

/** One day, or "first through last (N days)" with both ends included. */
export function formatTimeOffRange(range: Pick<TimeOffRange, "startDate" | "endDate" | "days">): string {
  if (range.startDate === range.endDate) return formatTimeOffDay(range.startDate);
  return `${formatTimeOffDay(range.startDate)} through ${formatTimeOffDay(range.endDate)} (${range.days} days)`;
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

function accessError(ctx: Ctx): string | null {
  if (ctx.mode === "provider_dm" && ctx.role === "provider") return null;
  return "FAILED: only the business owner can set time off, from their own chat with Vinny.";
}

/** Fail closed: every branch says nothing was saved and what to tell the owner. */
function failureText(what: string, err: VillageCallError): string {
  if (err.status === 401 || err.status === 403 || err.status === 503) {
    return [
      `FAILED: couldn't ${what}. Vinny's connection to Village isn't working on Village's side right now. Nothing was saved.`,
      "This is a Village problem, not their account, plan, permissions, or settings. Don't suggest changing settings, and don't offer to retry now.",
      "Tell them plainly, and say they can mark days off in the Village app's hours screen in the meantime.",
    ].join(" ");
  }
  if (err.status >= 500) {
    return `FAILED: couldn't ${what}. Village didn't answer just now. Nothing was saved. It's a temporary problem on Village's side; offer to try again in a few minutes.`;
  }
  // 4xx is about the dates (end before start, already past, too long).
  return `FAILED: couldn't ${what}. ${err.error} Nothing was saved.`;
}

/** What the owner should hear about beyond the dates themselves. */
function addWarnings(result: TimeOffAdded): string[] {
  const lines: string[] = [];
  const jobs = result.jobsBooked.reduce((sum, j) => sum + j.jobs, 0);
  if (jobs > 0) {
    const where = result.jobsBooked
      .map((j) => `${formatTimeOffDay(j.date)}: ${j.jobs}`)
      .join("; ");
    lines.push(
      `- Heads up: ${plural(jobs, "job is", "jobs are")} already on the calendar in that time (${where}). Time off does not move or cancel them. Tell the owner.`,
    );
  }
  if (result.stillOpenDates.length > 0) {
    const many = result.stillOpenDates.length > 1;
    lines.push(
      `- ${result.stillOpenDates.map(formatTimeOffDay).join("; ")} ${many ? "have" : "has"} one-off hours set in the app, so the booking page will still offer ${many ? "them" : "it"}. They remove ${many ? "those dates" : "that date"} in the app's hours screen.`,
    );
  }
  return lines;
}

const READ_BACK =
  "Read the dates back to the owner in plain words, weekday included, and wait for their answer. After they say yes, call set_time_off again with confirmed=true. It saves exactly this preview.";

async function list(ctx: Ctx): Promise<string> {
  const result = await fetchTimeOff(ctx.tenantId);
  if (isVillageCallError(result)) return failureText("read their time off", result);
  if (result.timeOff.length === 0) {
    return "No upcoming time off saved. The booking page follows their weekly hours.";
  }
  return [
    "Upcoming time off (the booking page does not offer these days):",
    ...result.timeOff.map((r) => `- ${formatTimeOffRange(r)}`),
  ].join("\n");
}

async function preview(ctx: Ctx, action: "add" | "remove", startDate: string, endDate: string): Promise<string> {
  const input = { providerProfileId: ctx.tenantId, startDate, endDate, dryRun: true };
  const pending: PendingTimeOff = { action, startDate, endDate };

  if (action === "add") {
    const result = await addTimeOff(input);
    if (isVillageCallError(result)) return failureText("check those dates", result);
    if (result.alreadyOff >= result.days) {
      await clearPendingConfirm(ctx.conversationId, PENDING_TIME_OFF_KEY);
      return `Already marked off: ${formatTimeOffRange(result)}. Nothing to change. Nothing was written.`;
    }
    await savePendingConfirm<PendingTimeOff>(ctx.conversationId, PENDING_TIME_OFF_KEY, {
      issuedAt: Date.now(),
      data: { ...pending, startDate: result.startDate, endDate: result.endDate },
    });
    return [
      "Proposed time off (nothing saved yet):",
      `- Off ${formatTimeOffRange(result)}. The booking page will stop offering ${result.days === 1 ? "that day" : "those days"}. Weekly hours stay the same.`,
      ...(result.alreadyOff > 0
        ? [`- ${plural(result.alreadyOff, "of those days is", "of those days are")} already marked off.`]
        : []),
      ...addWarnings(result),
      "",
      READ_BACK,
    ].join("\n");
  }

  const result = await removeTimeOff(input);
  if (isVillageCallError(result)) return failureText("check those dates", result);
  if (result.removedDays === 0) {
    await clearPendingConfirm(ctx.conversationId, PENDING_TIME_OFF_KEY);
    return "No time off is saved on those dates. Nothing to remove. Call with action=list to see what is saved.";
  }
  await savePendingConfirm<PendingTimeOff>(ctx.conversationId, PENDING_TIME_OFF_KEY, {
    issuedAt: Date.now(),
    data: pending,
  });
  return [
    "Proposed change (nothing saved yet):",
    ...result.removed.map(
      (r) => `- Remove time off ${formatTimeOffRange(r)}. The booking page will offer ${r.days === 1 ? "that day" : "those days"} again on their weekly hours.`,
    ),
    "",
    READ_BACK,
  ].join("\n");
}

function savedText(pending: PendingTimeOff, result: TimeOffAdded | TimeOffRemoved): string {
  if (pending.action === "add") {
    const added = result as TimeOffAdded;
    return [
      `OK: Time off saved. Off ${formatTimeOffRange(added)}. The booking page no longer offers ${added.days === 1 ? "that day" : "those days"}.`,
      ...addWarnings(added),
    ].join("\n");
  }
  const removed = result as TimeOffRemoved;
  if (!removed.applied || removed.removedDays === 0) {
    return "Nothing changed: those days were already open. No time off was saved on them.";
  }
  return [
    "OK: Time off removed. Open for bookings again on their weekly hours:",
    ...removed.removed.map((r) => `- ${formatTimeOffRange(r)}`),
  ].join("\n");
}

async function save(ctx: Ctx): Promise<string> {
  const pending = await loadPendingConfirm<PendingTimeOff>(ctx.conversationId, PENDING_TIME_OFF_KEY);
  if (!pending) {
    return "There's no preview waiting for this. Call with confirmed=false and the dates first, and show it to the owner.";
  }
  if (!(await ownerRepliedSince(ctx, pending.issuedAt))) return SAME_TURN_REFUSAL;

  const input = {
    providerProfileId: ctx.tenantId,
    startDate: pending.data.startDate,
    endDate: pending.data.endDate,
    dryRun: false,
  };
  const result = pending.data.action === "add" ? await addTimeOff(input) : await removeTimeOff(input);
  // Used or stale either way; a new change needs a new preview.
  await clearPendingConfirm(ctx.conversationId, PENDING_TIME_OFF_KEY);
  if (isVillageCallError(result)) {
    return failureText(pending.data.action === "add" ? "save the time off" : "remove the time off", result);
  }
  if (pending.data.action === "add" && !result.applied) {
    return "FAILED: Village did not save the time off. Nothing was saved. Preview the dates again.";
  }
  return savedText(pending.data, result);
}

export const setTimeOff = createTool({
  name: "set_time_off",
  description:
    "Block specific dates the owner is not working, so their booking page stops offering them: " +
    "one day off ('I'm not working this Thursday', 'take the 4th off') or a vacation range ('on vacation Dec 20 to Jan 2'). " +
    "Weekly hours are not changed. Never use update_availability for a one-off day or a date range. " +
    "action add (default) blocks the dates; action remove reopens them ('I'm working Thursday after all'); " +
    "action list shows upcoming time off (no dates or confirmation needed). " +
    "Resolve the dates against the Clock and pass YYYY-MM-DD. For one day pass startDate only. " +
    "For a range pass startDate and endDate; both days are included. " +
    "ALWAYS call add or remove with confirmed=false first: that returns the exact dates and writes nothing. " +
    "Read them back and wait for the owner's reply. Only after they say yes, call again with confirmed=true; that saves exactly the preview.",
  parameters: z.object({
    action: z
      .enum(["add", "remove", "list"])
      .optional()
      .default("add")
      .describe("add (default) blocks dates; remove reopens them; list reads upcoming time off."),
    startDate: z
      .string()
      .optional()
      .describe("First day off, YYYY-MM-DD, in the provider's own calendar. Required for the preview."),
    endDate: z
      .string()
      .optional()
      .describe("Last day off, YYYY-MM-DD, included. Omit for a single day."),
    confirmed: z
      .boolean()
      .optional()
      .default(false)
      .describe("Set true ONLY after the owner confirms the preview. Defaults to false (nothing written)."),
  }),
  handler: async (input, _opts): Promise<string> => {
    const ctx = requireCtx();
    const denied = accessError(ctx);
    if (denied) return denied;

    // runAgentLoop bypasses Zod: read every field defensively.
    const raw = input as { action?: unknown; startDate?: unknown; endDate?: unknown; confirmed?: unknown };
    if (raw.action === "list") return list(ctx);
    if (raw.confirmed === true) return save(ctx);

    const action = raw.action === "remove" ? "remove" : "add";
    const startDate = typeof raw.startDate === "string" ? raw.startDate.trim() : "";
    const endDate = typeof raw.endDate === "string" && raw.endDate.trim() ? raw.endDate.trim() : startDate;
    if (!DATE.test(startDate) || !DATE.test(endDate)) {
      return "Which day or days? Get the dates from the owner, resolve them against the Clock, and pass startDate (and endDate for a range) as YYYY-MM-DD.";
    }
    return preview(ctx, action, startDate, endDate);
  },
});
