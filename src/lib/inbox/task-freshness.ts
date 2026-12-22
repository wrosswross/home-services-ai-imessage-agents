// One staleness rule for Needs You. The briefing count,
// the Needs You list, Vinny's tools, the to-do list and the daily digest all
// read it, so they never disagree about what still needs the owner.
//
// Only lead and quote items age out. Money and connection items (unsent
// drafts, failed autopay, disputes, QuickBooks, lead ads, schedule conflicts,
// crew) stay until someone acts on them, however old.
//
// Stale items stay `open` and move to an "Older" group. They just stop
// counting. The one exception is a test lead whose requested time passed,
// which closes itself (close-passed-test-leads.ts).

import type { InboxTaskKind } from "@prisma/client";

export const STALE_AFTER_DAYS = 14;
export const REQUESTED_TIME_GRACE_HOURS = 24;

const DAY_MS = 24 * 60 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;

// Same value as TIME_PICK_EVENT_SOURCE in instant-quote/time-pick.ts. Copied
// so this module stays pure (that file loads Prisma).
const TIME_PICK_EVENT_SOURCE = "instant_quote_time_pick";

/** The only kinds that can go stale. Every other kind is always fresh. */
export const STALEABLE_TASK_KINDS: readonly InboxTaskKind[] = [
  "callback_requested",
  "quote_requested",
  "held_message",
  "lead_gone_quiet",
];

export type StaleReason = "older_than_14_days" | "requested_time_passed";

export type TaskFreshness = {
  stale: boolean;
  reason: StaleReason | null;
};

export type FreshnessTaskInput = {
  kind: InboxTaskKind;
  createdAt: Date;
  metadata: unknown;
};

export type FreshnessEventInput = {
  kind: string;
  createdAt: Date;
  metadata?: unknown;
};

const asRecord = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;

const parseInstant = (value: unknown): Date | null => {
  if (typeof value !== "string" || value.trim() === "") return null;
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? null : d;
};

// A time pick can land a few minutes before the lead's task is bumped for
// the same visit (the pick and the form fill race). Anything older belongs
// to an earlier visit.
const SAME_VISIT_GRACE_MS = 60 * 60 * 1000;

/**
 * When the current visit started: the task's createdAt (a new lead from the
 * same customer bumps it) or its latest reopen, whichever is later.
 */
export function currentVisitStartedAt(
  createdAt: Date,
  events: readonly FreshnessEventInput[],
): Date {
  let start = createdAt.getTime();
  for (const event of events) {
    if (asRecord(event.metadata)?.reopened === true) {
      start = Math.max(start, event.createdAt.getTime());
    }
  }
  return new Date(start);
}

/**
 * The time the customer asked for on this visit: the latest of the task's
 * requestedTime and any time pick logged on its timeline since the visit
 * started (a customer can change their pick). A pick from an earlier visit
 * never makes a returning customer's new lead look stale.
 */
export function latestRequestedTime(
  metadata: unknown,
  events: readonly FreshnessEventInput[],
  visitStartedAt?: Date,
): Date | null {
  const candidates: Date[] = [];
  const requested = asRecord(asRecord(metadata)?.requestedTime);
  const fromMeta = parseInstant(requested?.startIso);
  if (fromMeta) candidates.push(fromMeta);

  const earliestPick = visitStartedAt
    ? visitStartedAt.getTime() - SAME_VISIT_GRACE_MS
    : Number.NEGATIVE_INFINITY;
  for (const event of events) {
    if (event.kind !== "external_outcome") continue;
    if (event.createdAt.getTime() < earliestPick) continue;
    const meta = asRecord(event.metadata);
    if (meta?.source !== TIME_PICK_EVENT_SOURCE) continue;
    const start = parseInstant(meta.startIso);
    if (start) candidates.push(start);
  }

  if (candidates.length === 0) return null;
  return new Date(Math.max(...candidates.map((d) => d.getTime())));
}

/**
 * Last sign of life: the task's createdAt (a new customer message or a reopen
 * bumps it) or its newest timeline event. Sweeper nudges are Village talking
 * to itself and do not count.
 */
export function lastTaskActivityAt(
  createdAt: Date,
  events: readonly FreshnessEventInput[],
): Date {
  let latest = createdAt.getTime();
  for (const event of events) {
    if (event.kind === "sweeper_nudge") continue;
    latest = Math.max(latest, event.createdAt.getTime());
  }
  return new Date(latest);
}

/** Pure. Whether an open Needs You item still counts, and why not. */
export function classifyTaskFreshness(
  task: FreshnessTaskInput,
  events: readonly FreshnessEventInput[],
  now: Date,
): TaskFreshness {
  if (!STALEABLE_TASK_KINDS.includes(task.kind)) {
    return { stale: false, reason: null };
  }

  // An open item means nothing was booked from the pick yet: confirming the
  // booking resolves the task.
  const requested = latestRequestedTime(
    task.metadata,
    events,
    currentVisitStartedAt(task.createdAt, events),
  );
  if (
    requested &&
    now.getTime() - requested.getTime() > REQUESTED_TIME_GRACE_HOURS * HOUR_MS
  ) {
    return { stale: true, reason: "requested_time_passed" };
  }

  const lastActivity = lastTaskActivityAt(task.createdAt, events);
  if (now.getTime() - lastActivity.getTime() > STALE_AFTER_DAYS * DAY_MS) {
    return { stale: true, reason: "older_than_14_days" };
  }

  return { stale: false, reason: null };
}

/** Test leads carry metadata.isTest (set when the task is written). */
export function isTestTaskMetadata(metadata: unknown): boolean {
  return asRecord(metadata)?.isTest === true;
}
