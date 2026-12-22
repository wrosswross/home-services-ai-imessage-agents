// Homepage poll picks 4 ("Get exit ready") and 5 ("Just curious, want to
// chat") end in a group text with Avery, Village's founder. This file holds the
// copy and the small parsers; founder-group.ts opens the group.

import { parseJoinBusinessName } from "@/lib/first-session/business-name";
import { normalizeSmartPunctuation } from "@/lib/first-session/intent";
import { JOIN_TRADE_SERVICE, parseJoinTrade } from "@/lib/first-session/join";

// "agent": the prospect agent brought Avery in with bring_in_founder.
export type FounderPath = "exit" | "chat" | "agent";

export const FOUNDER_EXIT_DETAILS_QUESTION =
  "Avery, our founder, does exit readiness checks himself. He ran a landscaping business for ten years before starting Village. What's your business called, and what kind of work do you do?";

export const FOUNDER_CHAT_OFFER =
  "Love that. Want me to start a group text with you and Avery, our founder? Or ask me anything here.";

export const FOUNDER_GROUP_STARTING_EXIT =
  "Thanks! Starting a group text with you and Avery now.";

export const FOUNDER_GROUP_STARTING_CHAT =
  "Starting a group text with you and Avery now.";

/** Sent 1:1 when the group could not be opened; the founder gets an email to text them himself. */
export const FOUNDER_DIRECT_FALLBACK =
  "Avery's going to text you directly in a minute.";

const INTRO_START = "Hi! Meet Avery Hollis, Village's founder.";
const INTRO_END = "I'll let you two take it from here.";

export const FOUNDER_CHAT_INTRO = `${INTRO_START} Avery, they texted in from village.example.com and wanted to chat. ${INTRO_END}`;

const AGENT_REASON_MAX_CHARS = 160;

/**
 * Group intro when the agent brings Avery in. The reason is the agent's one
 * line to Avery ("wants help pricing commercial truck washes"), so Avery can
 * pick up without scrolling the 1:1 thread.
 */
export function buildAgentFounderIntro(opts: {
  firstName?: string | null;
  businessName?: string | null;
  reason: string;
}): string {
  const name = opts.firstName?.trim();
  const business = opts.businessName?.trim();
  const who = name && business
    ? `${name} from ${business}`
    : name || (business ? `the owner of ${business}` : "they");
  const reason = opts.reason
    .replace(/[\u2013\u2014]/g, ",")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/[.!]+$/, "")
    .slice(0, AGENT_REASON_MAX_CHARS);
  const lead = reason ? ` Avery, ${who} ${reason}.` : ` Avery, ${who} texted in and wanted to talk with you.`;
  return `${INTRO_START}${lead} ${INTRO_END}`;
}

const QUOTE_MAX_CHARS = 120;

const EMOJI =
  /[\p{Extended_Pictographic}\p{Emoji_Modifier}\u{FE0F}\u{200D}\u{20E3}]/gu;

// "I own Green Lawns" is a name with a lead-in parseJoinBusinessName doesn't strip.
const OWNER_LEAD_IN = /^(?:i|we)\s+(?:run|own|have|operate)\s+/i;

// Words that only describe a trade. A "name" made of nothing else ("Lawn
// care", "Power washing services") is the trade typed first, not a name.
const TRADE_WORDS = new Set([
  "pressure", "power", "soft", "wash", "washing", "lawn", "lawns", "care",
  "landscaping", "mowing", "yard", "auto", "car", "mobile", "detailing",
  "junk", "removal", "hauling", "gutter", "gutters", "cleaning", "house",
  "home", "residential", "cleaner", "cleaners", "service", "services",
  "business", "company", "and", "&", "work",
]);

// The answer's two halves: "Pure Wash, pressure washing", "Green Lawns - we
// mow", or two texts the coalesce window joined with a newline.
// Hyphen, en dash or em dash between spaces.
const SPLIT = /\s*(?:\n|,|;|\s[-\u2013\u2014]\s)\s*/;

/**
 * Business name and trade from the reply to "What's your business called,
 * and what kind of work do you do?". Only a reply with both halves, a real
 * name first and a trade we know second, counts; anything else is null and
 * the intro quotes their words instead of guessing.
 */
export function parseExitDetails(
  body: string,
): { businessName: string; trade: string } | null {
  const text = normalizeSmartPunctuation(body).trim();
  const parts = text.split(SPLIT).filter((part) => part.trim().length > 0);
  if (parts.length < 2) return null;

  const [namePart, ...rest] = parts;
  const businessName = parseJoinBusinessName(namePart!.replace(OWNER_LEAD_IN, ""));
  if (!businessName) return null;
  // "a lawn care company" describes the business; it doesn't name it.
  if (/^(a|an)\s/i.test(businessName)) return null;
  const words = businessName.toLowerCase().split(/\s+/);
  if (words.every((word) => TRADE_WORDS.has(word))) return null;

  const trade = parseJoinTrade(rest.join(" "));
  if (trade === "other") return null;
  return { businessName, trade: JOIN_TRADE_SERVICE[trade].toLowerCase() };
}

/** Their answer as one tidy line for a quote, trimmed to about 120 characters. */
function quotable(answer: string): string {
  const flat = normalizeSmartPunctuation(answer)
    .replace(/"/g, "'")
    .replace(/\s+/g, " ")
    .trim();
  if (flat.length <= QUOTE_MAX_CHARS) return flat;
  return `${flat.slice(0, QUOTE_MAX_CHARS - 3).trimEnd()}...`;
}

/** Village's one message in the exit-readiness group, filled from their answer. */
export function founderExitIntro(answer: string | null): string {
  const ask = "They'd like to talk about getting exit ready.";
  const details = answer ? parseExitDetails(answer) : null;
  if (details) {
    return `${INTRO_START} Avery, this is the owner of ${details.businessName}, a ${details.trade} business. ${ask} ${INTRO_END}`;
  }
  const quoted = answer ? quotable(answer) : "";
  if (quoted) {
    return `${INTRO_START} Avery, they run: "${quoted}". ${ask} ${INTRO_END}`;
  }
  return `${INTRO_START} Avery, they texted in from village.example.com. ${ask} ${INTRO_END}`;
}

const YES =
  /^(?:y|ya|yah|yas|yes+|yea|yeah|yep|yup|sure|ok|okay|k|kk|bet|absolutely|definitely|of course|for sure|please|yes please|sure thing|sounds good|sounds great|let'?s do it|lets do it|let'?s chat|let'?s talk|i'?m in|i'?d love to|would love to|love to|why not)(?: will)?$/;

/**
 * Yes to "Want me to start a group text with you and Avery". Short replies only, so
 * "yes, but how much is it?" goes to the prospect agent, which can answer it.
 */
export function isFounderChatYes(body: string): boolean {
  const raw = normalizeSmartPunctuation(body).trim().toLowerCase();
  if (!raw || raw.includes("?")) return false;
  const thumbsUp = /\u{1F44D}/u.test(raw);
  const text = raw
    .replace(EMOJI, " ")
    .replace(/[\u{1F3FB}-\u{1F3FF}]/gu, " ")
    .replace(/[.!,]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!text) return thumbsUp;
  return YES.test(text);
}
