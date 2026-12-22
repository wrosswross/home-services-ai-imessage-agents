/**
 * Retry timing: attempt 1 at completion, attempt 2 three
 * days later, attempt 3 seven days after completion. Matches counsel's terms
 * ("may try again up to two more times within 7 days").
 */
export const MAX_AUTOPAY_ATTEMPTS = 3;

const DAY_MS = 24 * 60 * 60 * 1000;
const OFFSET_DAYS_BY_ATTEMPT: Record<number, number> = { 1: 0, 2: 3, 3: 7 };

/** When attempt `attemptNumber` runs, counted from the visit's completion. Null past the last. */
export function autopayAttemptAt(completedAt: Date, attemptNumber: number): Date | null {
  const offset = OFFSET_DAYS_BY_ATTEMPT[attemptNumber];
  return offset === undefined ? null : new Date(completedAt.getTime() + offset * DAY_MS);
}

/**
 * The next attempt after a soft decline on `attemptNumber`, or null when that
 * was the last. A late run (say attempt 2 ran on day 6) never pushes the next
 * one past day 7, and never schedules it in the past.
 */
export function nextAutopayAttemptAt(
  completedAt: Date,
  attemptNumber: number,
  now: Date,
): Date | null {
  if (attemptNumber >= MAX_AUTOPAY_ATTEMPTS) return null;
  const at = autopayAttemptAt(completedAt, attemptNumber + 1);
  if (!at) return null;
  return at.getTime() > now.getTime() ? at : now;
}
