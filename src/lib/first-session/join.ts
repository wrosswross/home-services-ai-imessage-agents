// JOIN: the "sign up by text" keyword for videos, the Instagram bio, door
// hangers and the home page. Unlike the ad keywords (WASH, MOW...), which lead
// with a demo, JOIN is signup-first: welcome, ask the trade, a word about that
// trade, then straight to the details the signup link needs.

export const JOIN_KEYWORD = "JOIN";

export const JOIN_WELCOME_BUBBLES = [
  "Welcome to Village! :)",
  "What kind of work do you do?",
];

export const JOIN_NEXT_QUESTION =
  "If you're open to working together, let's make you a booking page so customers can easily schedule you for quotes and jobs. It's free to set up, no credit card needed. What's your business called?";

/** After the business name: the next detail the signup link needs. */
export const JOIN_BUSINESS_NAME_REPLY =
  "Love that name! What area do you work in?";

export type JoinTrade =
  | "pressure_washing"
  | "lawn_care"
  | "auto_detailing"
  | "junk_removal"
  | "gutter_cleaning"
  | "house_cleaning"
  | "other";

/** The service name seeded on the signup draft (JOIN and the ad keywords). */
export const JOIN_TRADE_SERVICE: Record<Exclude<JoinTrade, "other">, string> = {
  pressure_washing: "Pressure washing",
  lawn_care: "Lawn care",
  auto_detailing: "Auto detailing",
  junk_removal: "Junk removal",
  gutter_cleaning: "Gutter cleaning",
  house_cleaning: "House cleaning",
};

// Founder lines only where they're true: the people who built Village have
// run pressure washing businesses and done landscaping work. Detailing, junk
// hauling, gutters, cleaning and other trades say what Village was built for,
// not who did the work.
const TRADE_BUBBLES: Record<JoinTrade, [string, string]> = {
  pressure_washing: [
    "Nice! Nothing beats washing a coat of yellow pollen off a driveway.",
    "That's great, because Village was actually built by people who have run pressure washing businesses. I was built to help automate scheduling, quoting, and invoicing customers. I can also help reschedule jobs if you ever get rained out, and much more.",
  ],
  lawn_care: [
    "Nice! Fresh pine straw and clean edges make a yard look brand new.",
    "That's great, because Village was actually built by people who have done landscaping work. I was built to help automate scheduling, quoting, and invoicing customers, including weekly visits. I can also help reschedule jobs if you ever get rained out, and much more.",
  ],
  auto_detailing: [
    "Nice! Between pollen and spilled snacks, there's always a car that needs you.",
    "That's great, because Village was built for detailers. I was built to help automate scheduling, quoting, and invoicing customers. I can also help reschedule jobs if you ever get rained out, and much more.",
  ],
  junk_removal: [
    "Nice! Clearing out a packed garage in one afternoon is real work.",
    "That's great, because Village was built for haulers. I was built to help automate scheduling, quoting by load size, and invoicing customers. I can also help reschedule jobs, and much more.",
  ],
  gutter_cleaning: [
    "Nice! Pulling a fall's worth of leaves out of a gutter before the first big rain saves a lot of headaches.",
    "That's great, because Village was built for gutter pros. I was built to help automate scheduling, quoting, and invoicing customers, including spring and fall cleanings. I can also help reschedule jobs if you ever get rained out, and much more.",
  ],
  house_cleaning: [
    "Nice! Walking someone into a spotless kitchen never gets old.",
    "That's great, because Village was built for cleaners. I was built to help automate scheduling, quoting, and invoicing customers, including weekly and biweekly visits. I can also help reschedule jobs, and much more.",
  ],
  other: [
    "Nice, love that!",
    "That's great, because Village was built for home service businesses like yours. I was built to help automate scheduling, quoting, and invoicing customers. I can also help reschedule jobs, and much more.",
  ],
};

/** True when the whole first text is JOIN ("join", "Join!", " JOIN "). */
export function isJoinKeyword(body: string): boolean {
  return (
    body
      .replace(/[^\p{L}\s]/gu, "")
      .trim()
      .toUpperCase() === JOIN_KEYWORD
  );
}

/**
 * Their trade from a free-text answer, including the other words people use
 * ("power washing", "I mow lawns", "mobile car wash", "cleanouts"). Order
 * matters: a car wash is detailing, a house wash is pressure washing.
 */
export function parseJoinTrade(body: string): JoinTrade {
  const text = body.toLowerCase().trim().replace(/[.!]+$/, "");
  if (
    /\bdetail|car ?wash|mobile ?wash|auto ?(spa|clean|care)|ceramic|paint correction|interior clean/.test(
      text,
    )
  ) {
    return "auto_detailing";
  }
  if (
    /pressure|power ?wash|soft ?wash|house ?wash|^wash(ing)?$|driveway|roof ?(wash|clean)|exterior clean|concrete clean|deck clean|siding/.test(
      text,
    )
  ) {
    return "pressure_washing";
  }
  if (/gutter|downspout|leaf ?guard/.test(text)) {
    return "gutter_cleaning";
  }
  if (
    /junk|haul|clean ?outs?|debris|dumpster|trash removal|furniture removal|estate clean/.test(
      text,
    )
  ) {
    return "junk_removal";
  }
  if (
    /(house|home|residential|deep|move[- ]?(in|out)|airbnb|office) ?clean|maid|janitorial|turnover|\bcleaner\b|cleaning (service|business|company)/.test(
      text,
    )
  ) {
    return "house_cleaning";
  }
  if (
    /lawn|landscap|\bmow|yard|grass|pine ?straw|mulch|hedge|shrub|trimm|edging|sod|garden/.test(
      text,
    )
  ) {
    return "lawn_care";
  }
  return "other";
}

/** What they typed, tidied, for a trade we don't have a template for. */
export function joinOtherServiceName(body: string): string | null {
  const cleaned = body.replace(/\s+/g, " ").trim().slice(0, 60);
  if (!cleaned) return null;
  return cleaned.charAt(0).toUpperCase() + cleaned.slice(1);
}

/** The reply after they name their trade: two trade bubbles, then the next question. */
export function joinTradeBubbles(trade: JoinTrade): string[] {
  return [...TRADE_BUBBLES[trade], JOIN_NEXT_QUESTION];
}
