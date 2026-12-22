/** Inclusive 15-minute and exclusive 20-minute lead time, matching the 5-minute producer. */
export const CLOCK_PROMPT_MIN_LEAD_MS = 15 * 60 * 1000;
export const CLOCK_PROMPT_MAX_LEAD_MS = 20 * 60 * 1000;

/** Live assignment statuses that may receive a clock prompt. */
export const CLOCK_PROMPT_ACTIVE_DISPATCH_STATUSES = ["sent", "accepted", "en_route"] as const;

export type ClockPromptActiveDispatchStatus =
  (typeof CLOCK_PROMPT_ACTIVE_DISPATCH_STATUSES)[number];

export const CLOCK_PROMPT_ACTIVE_DISPATCH_WHERE = {
  dispatchStatus: { in: [...CLOCK_PROMPT_ACTIVE_DISPATCH_STATUSES] },
  crewJobStatus: { not: "completed" as const },
};

export function isActiveClockPromptAssignment(dispatch: {
  dispatchStatus?: string | null;
  crewJobStatus?: string | null;
}): boolean {
  const status = dispatch.dispatchStatus;
  if (status !== "sent" && status !== "accepted" && status !== "en_route") {
    return false;
  }
  return dispatch.crewJobStatus !== "completed";
}

/** Unsent prompts stay eligible for retry until the JobDay start, not only in 15-20. */
export function isClockPromptRetryOpen(startsAt: Date, now: Date): boolean {
  return startsAt.getTime() > now.getTime();
}

/** Prefer the live (uncancelled) prompt when cancelled history shares a snapshot. */
export function selectLiveClockPrompt<
  T extends { scheduledStartSnapshot: Date; cancelledAt?: Date | null },
>(rows: T[], startsAt: Date): T | undefined {
  return rows.find(
    (row) => row.scheduledStartSnapshot.getTime() === startsAt.getTime() && !row.cancelledAt,
  );
}

export function isInClockPromptWindow(startsAt: Date, now: Date): boolean {
  const lead = startsAt.getTime() - now.getTime();
  return lead >= CLOCK_PROMPT_MIN_LEAD_MS && lead < CLOCK_PROMPT_MAX_LEAD_MS;
}

/** Late assignees can still get a scoped fallback until the job starts, if a prompt already went out. */
export function isLateClockPromptWindowOpen(startsAt: Date, now: Date): boolean {
  const lead = startsAt.getTime() - now.getTime();
  return lead > 0 && lead < CLOCK_PROMPT_MAX_LEAD_MS;
}

export function clockPromptWindow(now: Date): { windowStart: Date; windowEnd: Date } {
  return {
    windowStart: new Date(now.getTime() + CLOCK_PROMPT_MIN_LEAD_MS),
    windowEnd: new Date(now.getTime() + CLOCK_PROMPT_MAX_LEAD_MS),
  };
}

export { CLOCK_PROMPT_TEXT } from "./clock-prompt-copy";
