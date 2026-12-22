import { z } from "zod";

/**
 * Closed set of provider actions the attention resolver may recommend.
 * Callers must not pass arbitrary strings into mutation selectors.
 */
export const ATTENTION_ACTIONS = [
  "review",
  "approve_and_send",
  "complete_missing_details",
  "booking_response",
  "schedule_review",
  "reminder",
  "contact_repair",
  "crew_issue_review",
  "review_details",
  "job_closeout",
] as const;

export const AttentionActionSchema = z.enum(ATTENTION_ACTIONS);
export type AttentionAction = z.infer<typeof AttentionActionSchema>;

const ATTENTION_ACTION_SET: ReadonlySet<string> = new Set(ATTENTION_ACTIONS);

export function isAttentionAction(value: string): value is AttentionAction {
  return ATTENTION_ACTION_SET.has(value);
}

/** Safe fallback when no more specific action is justified by known facts. */
export const ATTENTION_FALLBACK_ACTION: AttentionAction = "review_details";
