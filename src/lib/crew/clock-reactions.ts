/**
 * Crew clock-in from a thumbs-up stays off.
 *
 * Inbound `x-blooio-event: message.reaction` is parsed in
 * `src/lib/channels/blooio/parse-reaction.ts` and used for onboarding cards.
 * This gate still returns null, so a like on a clock prompt does not clock
 * anyone in. Reply clock-in stays the supported path. Keep Village
 * `CREW_CLOCK_REACTION_ENABLED` in sync so prompt copy does not drift.
 */
export const CREW_CLOCK_REACTION_ENABLED = false;

export type VerifiedClockReaction = {
  senderPhoneE164: string;
  targetExternalMessageId: string;
  isThumbsUp: boolean;
};

/**
 * Never guess reaction fields. Returns null unless the verified payload shape
 * is enabled and present.
 */
export function parseVerifiedClockReaction(_payload: unknown): VerifiedClockReaction | null {
  if (!CREW_CLOCK_REACTION_ENABLED) return null;
  return null;
}

export function isReactionClockInSupported(): boolean {
  return CREW_CLOCK_REACTION_ENABLED;
}
