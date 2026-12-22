// Reading a free-text reply when the script expected a short answer. The
// scripts only handle the happy path; anything that reads as a question, a
// homeowner request, or a long story goes to an agent with the thread instead
// of being forced into the next scripted step.

/**
 * iPhones type curly quotes by default ("I’m", "Nick’s"). Every pattern here
 * is written with straight quotes, so fold them first.
 */
export function normalizeSmartPunctuation(body: string): string {
  return body
    .replace(/[\u2018\u2019\u201A\u2032]/g, "'")
    .replace(/[\u201C\u201D\u201E\u2033]/g, '"');
}

const QUESTION_START =
  /^(what|how|who|why|when|where|which|is|are|can|could|do|does|did|will|would|should|wait|huh)\b/;

/** "how much is this?", "who is this", "wait what". */
export function looksLikeQuestion(body: string): boolean {
  const text = normalizeSmartPunctuation(body).trim().toLowerCase();
  if (!text) return false;
  return text.includes("?") || QUESTION_START.test(text);
}

const PROVIDER_SIGNAL =
  /\b(i|we) (do|run|own|offer|started)\b|\bi'?m an? (\w+ )?(owner|contractor|detailer|cleaner|landscaper|hauler|plumber|electrician|painter|handyman)\b|\bmy (business|company|crew|customers|clients|llc)\b|\b(i|we) have an? (\w+ )?(business|company)\b/;

const HOMEOWNER_SIGNAL =
  /\b(i|we) need\b|\blooking for (someone|a|an)\b|\bneed (someone|somebody|a quote|an estimate)\b|\bmy (house|home|yard|driveway|gutters|roof|deck|garage|backyard|front yard)\b|\bcan (you|someone|somebody|y'?all) (come|clean|fix|mow|wash|haul|pressure wash|power wash)\b/;

/**
 * Which side of the shared line a free-text reply comes from, when it says so
 * plainly. Null when it doesn't; the caller decides what to do then.
 */
export function inferFirstSessionRole(
  body: string,
): "home_service" | "need_work" | null {
  const text = normalizeSmartPunctuation(body).toLowerCase();
  const provider = PROVIDER_SIGNAL.test(text);
  const homeowner = HOMEOWNER_SIGNAL.test(text);
  if (provider && !homeowner) return "home_service";
  if (homeowner && !provider) return "need_work";
  return null;
}

const NOT_A_TRADE =
  /^(hi|hey|hello|yo|sup|ok|okay|k|kk|yes|yeah|yep|sure|cool|nice|great|no|nope|nah|idk|maybe|none|nothing|thanks|thank you|lol|stop|cancel|help|info|join|start)$/;

/**
 * True when a reply to "What kind of work do you do?" is a trade name we can
 * use as-is ("Pressure washing", "window cleaning"). Questions, homeowner
 * requests, greetings, and long messages are not; those go to the agent.
 */
export function isPlainTradeAnswer(body: string, recognized: boolean): boolean {
  const text = normalizeSmartPunctuation(body)
    .trim()
    .toLowerCase()
    .replace(/[.!]+$/, "");
  // An emoji or "??" is not a trade, and would be saved as a service name.
  if (!/\p{L}/u.test(text) || NOT_A_TRADE.test(text)) return false;
  if (looksLikeQuestion(text)) return false;
  if (inferFirstSessionRole(text) === "need_work") return false;
  const words = text.split(/\s+/).length;
  // A recognized trade can come in a sentence ("I mostly do pressure washing
  // and some gutters"). An unknown one has to be short to be a trade name.
  return recognized ? words <= 12 : words <= 5;
}
