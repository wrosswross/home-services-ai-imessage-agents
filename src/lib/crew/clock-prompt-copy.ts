import { CREW_CLOCK_REACTION_ENABLED } from "@/lib/crew/clock-reactions";

/**
 * Shared clock-prompt copy. Village `src/lib/jobs/clock-prompt-copy.ts` must
 * keep the same `clockPromptText()` branches so crew SMS does not drift.
 */
export const CLOCK_PROMPT_REPLY_ONLY_TEXT =
  "Everyone should reply to this message when you arrive to clock in for the job.";

export const CLOCK_PROMPT_THUMBS_UP_TEXT =
  "Everyone should thumbs up or reply to this message when you arrive to clock in for the job.";

/** Deterministic copy: thumbs-up wording is included only when the gate is on. */
export function clockPromptText(
  reactionsEnabled: boolean = CREW_CLOCK_REACTION_ENABLED,
): string {
  return reactionsEnabled ? CLOCK_PROMPT_THUMBS_UP_TEXT : CLOCK_PROMPT_REPLY_ONLY_TEXT;
}

export const CLOCK_PROMPT_TEXT = clockPromptText();
