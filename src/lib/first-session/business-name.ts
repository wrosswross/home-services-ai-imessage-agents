// The reply to JOIN's "What's your business called?". Business names are
// free-form ("Nick’s Pressure Washing & Co", "j&m exteriors llc 🧽"), so this
// accepts nearly anything short that reads as a name and only turns away
// questions, declines, homeowner requests, and multi-sentence stories. Those
// go to the prospect agent with the thread instead.

import {
  inferFirstSessionRole,
  normalizeSmartPunctuation,
} from "@/lib/first-session/intent";

const MAX_WORDS = 10;
const MAX_CHARS = 80;

const EMOJI =
  /[\p{Extended_Pictographic}\p{Emoji_Modifier}\u{FE0F}\u{200D}\u{20E3}\u{1F1E6}-\u{1F1FF}]/gu;

// "It's called X", "my business is X", "we're X". Longest phrasing first.
const LEAD_IN =
  /^(?:(?:my|the|our) (?:business|company)(?: name)? is(?: called)?|(?:the |our |my )?name(?:'s| is)|it(?:'s| is)? called|its called|we(?:'re| are)? called|it(?:'s| is)|its|we(?:'re| are)|we go by|called)\s*[:,-]?\s+/i;

const NOT_A_NAME =
  /^(hi|hey|hello|yo|sup|ok|okay|k|kk|yes|yeah|yep|sure|cool|nice|great|no|nope|nah|na|n\/a|none|nothing|idk|maybe|thanks|thank you|ty|lol|stop|cancel|help|info|join|start|not yet|none yet|tbd|no name|just me|me|myself)$/;

const DECLINE =
  /\b(don'?t|do not|haven'?t|have not|not sure|no idea|no name|not yet|none yet|doesn'?t|undecided|working on it|still deciding|no business)\b/;

// Stricter than looksLikeQuestion: "Avery's Lawn Care" and "Do It Right
// Pressure Washing" are names, not questions.
const QUESTION =
  /\?|^(what|how|who|why|when|where|which|wait|huh)\b|^(can|could|do|does|did|will|would|should) (you|u|i|we|y'?all)\b|^(is|are) (it|this|that|there|you|u)\b/;

const ABBREVIATION = /\b(co|inc|corp|ltd|bros|jr|sr|llc|st)\.$/i;

const SUFFIXES: Record<string, string> = {
  llc: "LLC",
  pllc: "PLLC",
  inc: "Inc",
  co: "Co",
  ltd: "Ltd",
  corp: "Corp",
};
const SMALL_WORDS = new Set(["and", "of", "the", "n", "&"]);

/** True when a "." or "!" ends a sentence with more text after it. */
function hasSecondSentence(text: string): boolean {
  for (const match of text.matchAll(/(\S+)[.!]+\s+\S/gu)) {
    if (!ABBREVIATION.test(`${match[1]}.`)) return true;
  }
  return false;
}

/** All-lowercase names get title case; anything they capitalized stays as typed. */
function titleCase(name: string): string {
  if (/\p{Lu}/u.test(name)) return name;
  return name
    .split(" ")
    .map((word, index) => {
      const bare = word.replace(/\.$/, "");
      const suffix = SUFFIXES[bare];
      if (suffix) return word.replace(bare, suffix);
      if (index > 0 && SMALL_WORDS.has(word)) return word;
      return word.replace(
        /(^|&)(\p{L})/gu,
        (_m, before: string, letter: string) => before + letter.toUpperCase(),
      );
    })
    .join(" ");
}

/**
 * The business name in a reply to "What's your business called?", tidied
 * (straight apostrophes, no emojis, no lead-in, title case if all lowercase),
 * or null when the reply isn't a name and the agent should answer it.
 */
export function parseJoinBusinessName(body: string): string | null {
  const raw = normalizeSmartPunctuation(body).trim();
  // Two texts merged by the coalesce window ("Nick's Pressure Washing\nNick
  // Smith") are two answers; the agent sorts those out.
  if (!raw || /\n/.test(raw)) return null;

  let text = raw.replace(EMOJI, " ").replace(/\s+/g, " ").trim();
  const lower = text.toLowerCase();
  if (QUESTION.test(lower)) return null;
  if (DECLINE.test(lower)) return null;
  if (inferFirstSessionRole(lower) === "need_work") return null;

  text = text.replace(LEAD_IN, "");
  text = text.replace(/^"+|"+$/g, "").trim();
  if (/^'.*'$/.test(text)) text = text.slice(1, -1).trim();
  text = text.replace(/[\s!,;:~]+$/, "");
  if (!ABBREVIATION.test(text)) text = text.replace(/\.+$/, "");
  text = text.trim();

  if (!/\p{L}/u.test(text)) return null;
  if (NOT_A_NAME.test(text.toLowerCase().replace(/[.!]+$/, ""))) return null;
  if (hasSecondSentence(text)) return null;
  if (text.length > MAX_CHARS || text.split(" ").length > MAX_WORDS) return null;

  return titleCase(text);
}
