// Tools that only record what the person said. Their result never shows up in
// the reply, so when the model writes its reply in the same response as one of
// these calls, the loop can send that reply without a second Claude call (the
// slowest part of a turn: signup turns spent 1.3 to 2.4s on it).
//
// A tool not listed here is treated as one whose result the reply needs, so
// forgetting to list a new tool only costs speed, never a wrong reply.

export const RECORD_ONLY_TOOL_NAMES = new Set([
  // prospect (signup by text)
  "record_signup_details",
  // homeowner
  "record_task_fact",
  "record_identity",
]);

/**
 * A record-only tool puts this in its result when the turn has a next step
 * that needs another tool (e.g. the email just landed, so send the signup
 * link). The loop then waits for the model instead of finishing early.
 */
export const NEXT_STEP_MARKER = "Next step:";

const FAILED_RESULT = /^\s*(Error|FAILED)\b/;

export function isRecordOnlyToolName(name: string): boolean {
  return RECORD_ONLY_TOOL_NAMES.has(name);
}

/** True when a record-only call succeeded and asks for nothing more. */
export function recordResultIsFinal(result: string): boolean {
  return !FAILED_RESULT.test(result) && !result.includes(NEXT_STEP_MARKER);
}
