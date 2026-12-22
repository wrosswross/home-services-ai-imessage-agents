/**
 * Deterministic yes/no classifier for a linked JobDay reschedule request.
 * Clear short accept/decline only. Anything with extra intent stays ambiguous
 * so Village can mark needs_attention without moving the calendar.
 */

export type RescheduleReplyDecision = "accepted" | "declined" | "needs_attention";

const ACCEPT_EXACT = new Set([
  "yes",
  "yeah",
  "yep",
  "yup",
  "sure",
  "ok",
  "okay",
  "alright",
  "all right",
  "works",
  "that works",
  "works for me",
  "sounds good",
  "perfect",
  "confirmed",
  "confirm",
  "go ahead",
  "please do",
  "please",
  "absolutely",
  "fine",
  "thats fine",
  "that's fine",
  "no problem",
  "no worries",
]);

const DECLINE_EXACT = new Set([
  "no",
  "nope",
  "nah",
  "cannot",
  "can't",
  "can not",
  "not possible",
  "doesnt work",
  "doesn't work",
  "wont work",
  "won't work",
  "no thanks",
  "no thank you",
  "sorry no",
  "sorry",
]);

const ACCEPT_PREFIX = /^(yes|yeah|yep|yup|sure|ok|okay)\b/;
const DECLINE_PREFIX = /^(no|nope|nah)\b/;

function normalizeReply(body: string): string {
  return body
    .trim()
    .toLowerCase()
    .replace(/[.!?]+$/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

/** True when the message is only a short confirmation or thanks wrapper. */
function isShortWrapper(normalized: string, head: string): boolean {
  const rest = normalized.slice(head.length).trim();
  if (!rest) return true;
  return /^(please|thanks|thank you|that works|sounds good|thats fine|that's fine)$/.test(
    rest,
  );
}

export function classifyRescheduleReply(body: string): RescheduleReplyDecision {
  const normalized = normalizeReply(body);
  if (!normalized) return "needs_attention";

  // Long replies almost always carry conditions. Do not auto-apply those.
  if (normalized.split(" ").length > 6) return "needs_attention";

  if (ACCEPT_EXACT.has(normalized)) return "accepted";
  if (DECLINE_EXACT.has(normalized)) return "declined";

  const acceptHead = normalized.match(ACCEPT_PREFIX)?.[1];
  const declineHead = normalized.match(DECLINE_PREFIX)?.[1];
  if (acceptHead && declineHead) return "needs_attention";

  if (acceptHead && isShortWrapper(normalized, acceptHead)) return "accepted";
  if (declineHead && isShortWrapper(normalized, declineHead)) return "declined";

  return "needs_attention";
}
