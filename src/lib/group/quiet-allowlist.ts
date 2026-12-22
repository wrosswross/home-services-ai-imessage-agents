// Thin quiet allowlist for group threads (4+2).
//
// Default is run the agent. Skip only when the inbound is a social crumb
// with no Village-owned work signal and Village does not have an open
// question. Unsure means run the agent.

import {
  villageHasOpenQuestion,
  type GroupHistoryMessage,
} from "@/lib/group/classifier";

/** Agent replies with this (and nothing else) when it should post nothing. */
export const AGENT_SILENT_TOKEN = "SILENT";

const WORK_SIGNAL =
  /\b(monday|tuesday|wednesday|thursday|friday|saturday|sunday|tmrw|tomorrow|today|tonight|this week)\b|\b(what time|still on|still good|are we on|plan around|expect (you|them|the crew)|arrival|reschedul|cancel|confirm)\b|\b\d{1,2}(:\d{2})?\s*(am|pm)\b|\bat \d{1,2}\b|\b(also (do|wash|add)|can you also|add the|extra work|driveway|patio|quote|how much|ballpark|price)\b|\b(otw|omw|on my way|heading to|en route|wrapping up|running late|booking|appointment|schedule)\b/i;

const SOCIAL_CRUMB_EXACT =
  /^(ok|okay|cool|nice|lol|lmao|haha|ha|yes|yep|yeah|sure|got it|sounds good|👍|❤️|🙏)([!.,\s]+(ok|okay|cool|nice|thanks|thx|got it|sure))*[!.,]*$/i;

const SOCIAL_CRUMB =
  /\b(thanks|thank you|thx|appreciate|great job|looked great|you guys (did|were)|venmo|zelle|cash tip|tip you)\b/i;

export function hasGroupWorkSignal(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return false;
  if (trimmed.includes("?")) return true;
  return WORK_SIGNAL.test(trimmed);
}

export function looksLikeSocialCrumb(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return true;
  if (SOCIAL_CRUMB_EXACT.test(trimmed)) return true;
  return SOCIAL_CRUMB.test(trimmed) && !hasGroupWorkSignal(trimmed);
}

export function looksLikeThanks(text: string): boolean {
  return /\b(thanks|thank you|thx|appreciate|great job|looked great)\b/i.test(
    text,
  );
}

/**
 * True when the group agent should not run. False (run the agent) is the
 * default. Provider messages are not special-cased: customers do not @Village.
 */
export function shouldSkipGroupAgent(
  text: string,
  recentMessages: GroupHistoryMessage[] = [],
): boolean {
  if (villageHasOpenQuestion(recentMessages)) return false;
  if (hasGroupWorkSignal(text)) return false;
  return looksLikeSocialCrumb(text);
}

/** Strip a SILENT sentinel (or empty) so nothing is posted to the thread. */
export function stripAgentSilentReply(
  text: string | null | undefined,
): string | null {
  if (!text) return null;
  const trimmed = text.trim();
  if (!trimmed) return null;
  if (/(?:^|\n)\s*SILENT[.!]?\s*$/i.test(trimmed)) return null;
  return text;
}
