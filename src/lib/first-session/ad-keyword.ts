// Ad keywords: a cold first text that is exactly one of these words came from
// an ad aimed at providers ("Text WASH to ..."). It skips the role question and
// goes straight to the provider pitch, and the word is kept for attribution.

import { JOIN_TRADE_SERVICE, type JoinTrade } from "@/lib/first-session/join";

type AdTrade = Exclude<JoinTrade, "other">;

/** Keyword → the trade it implies (seeds the signup draft and the pitch), or null. */
export const AD_KEYWORDS: Record<string, AdTrade | null> = {
  QUOTE: null,
  PAID: null,
  // The "start a business" page (/for/start). Not START: that is the carrier
  // opt-in keyword handled in src/lib/suppression/sms.ts.
  LAUNCH: null,
  WASH: "pressure_washing",
  JUNK: "junk_removal",
  DETAIL: "auto_detailing",
  MOW: "lawn_care",
};

export type AdKeyword = {
  keyword: string;
  /** The service name seeded on the signup draft, or null. */
  service: string | null;
  trade: AdTrade | null;
};

/**
 * The ad keyword in a first text, or null. Only a whole-message match counts
 * ("wash", "WASH!", " Junk "), so a sentence that happens to contain the word
 * still gets the role question.
 */
export function parseAdKeyword(body: string): AdKeyword | null {
  const word = body
    .replace(/[^\p{L}\s]/gu, "")
    .trim()
    .toUpperCase();
  if (!word || /\s/.test(word)) return null;
  if (!Object.prototype.hasOwnProperty.call(AD_KEYWORDS, word)) return null;
  const trade = AD_KEYWORDS[word] ?? null;
  return {
    keyword: word,
    service: trade ? JOIN_TRADE_SERVICE[trade] : null,
    trade,
  };
}
