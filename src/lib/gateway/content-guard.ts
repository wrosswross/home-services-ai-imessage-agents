// Customer-bound text with the agent's internal wording never goes
// out. Every phrase here was seen reaching a customer in production (Nov 2026
// evidence log) or is a shape that only the machinery produces.

export type ContentGuardHit = { phrase: string };

const PHRASES: ReadonlyArray<{ label: string; re: RegExp }> = [
  { label: "uuid", re: /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/i },
  { label: "invite to move", re: /\binvite to move\b/i },
  { label: "dashboard update", re: /\bdashboard update\b/i },
  { label: "conversation focus", re: /\bconversation focus\b/i },
  { label: "the clock says", re: /\bthe clock says\b/i },
  { label: "i'll look up", re: /\bi['’]ll look up\b/i },
  { label: "let me check", re: /\blet me check\b/i },
  { label: "so i'll create a new one", re: /\bso i['’]ll create a new one\b/i },
  { label: "from today", re: /\bfrom today \((mon|tue|wed|thu|fri|sat|sun)/i },
  { label: "tool result prefix", re: /^(OK|FAILED|RESULT|ASK FIRST):/m },
  { label: "booking id", re: /\bbooking id\b/i },
  { label: "token", re: /\btoken:/i },
  {
    label: "tool name",
    // Not inside an email address or handle (mark_jones@example.com).
    re: /(?<![\w.@])(?:send|draft|create|get|list|update|record|mark|move|reschedule|cancel|check|lookup|void|relay|resolve)_[a-z]+(?:_[a-z]+)*(?![\w@.])/,
  },
];

/** First internal phrase in `body`, or null when it is fit for a customer. */
/** Links are checked as a whole elsewhere; a token inside one is not leaked wording. */
const withoutLinks = (text: string) =>
  text.replace(/(?:\bhttps?:\/\/|\b[\w-]+(?:\.[\w-]+)*\.(?:com|app|co|io|net|org)\/)\S+/gi, " ");

export function checkCustomerText(body: string): ContentGuardHit | null {
  const text = body.trim();
  if (!text) return { phrase: "empty" };
  const prose = withoutLinks(text);
  for (const { label, re } of PHRASES) {
    if (re.test(prose)) return { phrase: label };
  }
  // "I'll do X:" with nothing after it is narration of a step, not a message.
  if (/:\s*$/.test(text)) return { phrase: "ends with a colon" };
  return null;
}

/**
 * The owner's thread gets the same guard plus the labels that
 * only tool results carry. The owner never sees the machinery (P4).
 */
const OWNER_EXTRA: ReadonlyArray<{ label: string; re: RegExp }> = [
  { label: "delivery:", re: /\bdelivery:/i },
  { label: "customerNotified", re: /\bcustomerNotified\b/ },
  { label: "raw json", re: /^\s*[[{]\s*"/m },
];

export function checkOwnerText(body: string): ContentGuardHit | null {
  const hit = checkCustomerText(body);
  if (hit) return hit;
  const prose = withoutLinks(body);
  for (const { label, re } of OWNER_EXTRA) {
    if (re.test(prose)) return { phrase: label };
  }
  return null;
}
