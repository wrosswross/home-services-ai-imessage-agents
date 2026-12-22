/**
 * Shared clock-prompt copy. Village Comms must keep the same
 * `clockPromptText()` branches so crew SMS does not drift.
 *
 * `CREW_CLOCK_REACTION_ENABLED` stays false until a captured Blooio inbound
 * reaction payload is verified locally. Do not invent field names.
 *
 * Exact verification still needed (the messaging side inbound today):
 * 1. Event type: capture the `x-blooio-event` header used for a thumbs-up.
 *    Local inbound only enqueues `message.received` and acks every other event.
 * 2. Sender field: which body key identifies the reactor (message path uses
 *    `sender` or `external_id`).
 * 3. Target correlation: which body key is the reacted-to Blooio message id,
 *    and that it equals `JobDayClockPrompt.externalMessageId` (Village) and
 *    `Message.blooioMessageSid` / clock-prompt fact `externalMessageId`
 *    (the messaging side).
 * 4. Thumbs-up value: the field and normalized like / thumbs-up value.
 *    Local Zod inbound has no `reaction`, `tapback`, or `target_message_id`.
 *
 * After a local capture proves all four, flip the gate on both sides and
 * implement `parseVerifiedClockReaction` in the messaging side against that shape.
 * Reply-based clock-in stays supported either way.
 */
export const CREW_CLOCK_REACTION_ENABLED = false;

export const CLOCK_PROMPT_REPLY_ONLY_TEXT =
  "Everyone should reply to this message when you arrive to clock in for the job.";

export const CLOCK_PROMPT_THUMBS_UP_TEXT =
  "Everyone should thumbs up or reply to this message when you arrive to clock in for the job.";

/** Deterministic copy: thumbs-up wording is included only when the gate is on. */
export function clockPromptText(reactionsEnabled: boolean = CREW_CLOCK_REACTION_ENABLED): string {
  return reactionsEnabled ? CLOCK_PROMPT_THUMBS_UP_TEXT : CLOCK_PROMPT_REPLY_ONLY_TEXT;
}

export const CLOCK_PROMPT_TEXT = clockPromptText();
