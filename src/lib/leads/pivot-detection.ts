// inferTradeFromText: lightweight keyword-based trade inference.
//
// Used by the pivot detection step in process-inbound.ts to decide whether
// an inbound message is asking about a different service category than the
// current ConversationNeed. When the categories differ and the prior need
// has status "cards_sent", the old need is closed so the agent starts fresh.
//
// Scoring: sum of keyword lengths for every matching keyword. Long phrases
// beat short ones ("water heater" > "leak"), and multiple hits in one trade
// beat a single hit in another. Returns null when no trade matches.

const TRADE_KEYWORDS: Record<string, string[]> = {
  plumbing: [
    "plumb", "plumber", "drain", "water heater", "toilet", "faucet", "pipe",
    "sewer", "garbage disposal",
  ],
  hvac: [
    "hvac", "ac", "a/c", "air condition", "heating", "furnace", "thermostat",
    "duct", "heat pump", "mini split",
  ],
  electrical: [
    "electric", "electrician", "outlet", "breaker", "panel", "light fixture",
    "wiring", "circuit",
  ],
  roofing:    ["roof", "shingle", "gutter"],
  cleaning:   ["cleaner", "cleaning", "house clean", "deep clean", "maid"],
  landscaping: [
    "landscap", "lawn", "yard", "mow", "tree", "garden", "irrigation",
    "sprinkler",
  ],
  pest:       ["pest", "exterminator", "rodent", "termite", "mice", "rat", "roach"],
  flooring:   ["floor", "tile", "carpet", "hardwood", "laminate", "lvp"],
  painting:   ["paint", "painter"],
  handyman:   ["handyman", "handywoman", "odd job"],
  childcare:  ["babysit", "nanny", "child care", "childcare"],
  pet:        ["dog walk", "pet sit", "groomer"],
  catering:   ["caterer", "catering", "private chef", "personal chef"],
};

/**
 * Returns the most likely trade category for `text`, or null if no trade
 * keywords match. Case-insensitive. Uses the old app's sum-of-lengths scoring.
 */
export function inferTradeFromText(text: string): string | null {
  const lower = text.toLowerCase();
  let bestTrade: string | null = null;
  let bestScore = 0;

  for (const [trade, keywords] of Object.entries(TRADE_KEYWORDS)) {
    let score = 0;
    for (const kw of keywords) {
      if (lower.includes(kw)) score += kw.length;
    }
    if (score > bestScore) {
      bestScore = score;
      bestTrade = trade;
    }
  }

  return bestTrade;
}
