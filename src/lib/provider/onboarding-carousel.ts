import { env } from "@/lib/env";

export const ONBOARDING_CARDS = [
  {
    id: "quote_customer",
    file: "01-welcome.png",
    instruction:
      "The provider gave a thumbs-up to the welcome card. They want help quoting a customer. Ask who the customer is and what the job is. Do not mention the carousel or the tapback. Reply in your normal voice.",
  },
  {
    id: "quote_job",
    file: "02-quote.png",
    instruction:
      "The provider gave a thumbs-up to the quote card. Help them quote their next job. Ask what the customer needs. Do not mention the carousel or the tapback. Reply in your normal voice.",
  },
  {
    id: "booking_page",
    file: "03-booking.png",
    instruction:
      "The provider gave a thumbs-up to the booking page card. Help them set up their booking page, or send the link if they already have one. Do not mention the carousel or the tapback. Reply in your normal voice.",
  },
  {
    id: "tour",
    file: "04-tour.png",
    instruction:
      "The provider gave a thumbs-up to the tour card. Walk one job from booked, to assigning crew or doing it themselves, to getting paid. Then ask where they want to start. Do not mention the carousel or the tapback. Reply in your normal voice.",
  },
  {
    id: "free_text",
    file: "05-text.png",
    instruction:
      "The provider gave a thumbs-up to the card that says they can just text what they need. Invite them to text a customer, a job, their schedule, or their crew. Do not start a quote or a tour unless they ask. Do not mention the carousel or the tapback.",
  },
] as const;

export type OnboardingCardId = (typeof ONBOARDING_CARDS)[number]["id"];

const FALLBACK_EN: Record<OnboardingCardId, string> = {
  quote_customer: "Who should I quote, and what do they need?",
  quote_job: "Tell me what the customer needs and I'll put a quote together.",
  booking_page:
    "Want me to set up your booking page, or send you the link if you already have one?",
  tour: "A job goes from booked, to crew or you doing it, to paid. Where do you want to start?",
  free_text:
    "Text me a customer, a job, your schedule, or your crew. Start wherever you are.",
};

const FALLBACK_ES: Record<OnboardingCardId, string> = {
  quote_customer: "¿A quién cotizo, y qué necesita?",
  quote_job: "Cuéntame qué necesita el cliente y armo la cotización.",
  booking_page:
    "¿Quieres que prepare tu página de reservas, o te mando el enlace si ya la tienes?",
  tour: "Un trabajo va de reservado, a equipo o hacerlo tú, a pagado. ¿Por dónde empezamos?",
  free_text:
    "Escríbeme un cliente, un trabajo, tu agenda o tu equipo. Empieza por donde quieras.",
};

// ─── Pre-signup (cold) carousel ──────────────────────────────────────────────
// Six cards for a provider who texted the shared line and has no account yet.
// Each card is something the prospect agent can actually do before signup.
// Blooio carousels cap at 6 images. Order here is the send order.
export const COLD_ONBOARDING_CARDS = [
  { id: "quote_customer", file: "01-welcome.png" },
  { id: "quote_job", file: "02-quote.png" },
  { id: "plan_route", file: "03-route.png" },
  { id: "bring_customers", file: "04-customers.png" },
  { id: "grow_reviews", file: "05-reviews.png" },
  { id: "free_text", file: "05-text.png" },
] as const;

export type ColdOnboardingCardId = (typeof COLD_ONBOARDING_CARDS)[number]["id"];

// The prospect agent gets the instruction; the fallback is used only when it
// returns nothing. Neither pushes signup: show the thing first.
const COLD_CARD_INSTRUCTIONS: Record<ColdOnboardingCardId, string> = {
  quote_customer:
    "The provider gave a thumbs-up to the card about quoting a customer. Start a sample quote with them (a demo, nothing goes to a customer): ask what their business is called (if you do not know), what the job is, and what they charge. A customer name is optional; if they have none, use a made-up one. Do not mention the carousel or the tapback.",
  quote_job:
    "The provider gave a thumbs-up to the quote card. Start a sample quote (a demo, nothing goes to a customer): ask what their business is called (if you do not know) and what the job is and what they charge. Do not mention the carousel or the tapback.",
  plan_route:
    "The provider gave a thumbs-up to the route card. Unless they already sent you their customers, you do not know where anyone lives. In one short message, ask for tomorrow's stops (up to 5) with an address for each (street and town is enough), plus where they start the day if you do not know it. Do not mention the carousel or the tapback.",
  bring_customers:
    "The provider gave a thumbs-up to the customers card. Ask them to send their customer list however they keep it: share contacts from their phone, a photo of a paper list, a screenshot, or a spreadsheet. Tell them iPhone users can select several contacts and share them in one go. Do not mention the carousel or the tapback.",
  grow_reviews:
    "The provider gave a thumbs-up to the reviews card. Offer to show how their Google reviews stack up against the top pros nearby: ask for their business name and the town they work in, if you do not know them. Do not mention the carousel or the tapback.",
  free_text:
    "The provider gave a thumbs-up to the card that says they can just text what they need. Invite them to text a job, a customer, tomorrow's stops, or what eats their time. Do not mention the carousel or the tapback.",
};

const COLD_CARD_FALLBACK_EN: Record<ColdOnboardingCardId, string> = {
  quote_customer:
    "Let's do a sample quote. Nothing goes to a customer. What's your business called, and what's the job?",
  quote_job:
    "Let's do a sample quote. Nothing goes to a customer. What's your business called, and what's the work and your price?",
  plan_route:
    "Send me tomorrow's stops, up to 5, with an address for each (street and town is enough), and where you start your day. I'll put them in the fastest order.",
  bring_customers:
    "Send me your customer list however you keep it: contacts, a photo of a paper list, a screenshot, or a spreadsheet.",
  grow_reviews:
    "What's your business called, and what town do you work in? I'll show you how your Google reviews stack up.",
  free_text:
    "Text me a job, a customer, or whatever eats your time. Start wherever you are.",
};

export function coldOnboardingCardAt(index: number) {
  return COLD_ONBOARDING_CARDS[index] ?? null;
}

export function coldOnboardingCardInstruction(
  cardId: ColdOnboardingCardId,
): string {
  return COLD_CARD_INSTRUCTIONS[cardId];
}

export function coldOnboardingCardFallback(
  cardId: ColdOnboardingCardId,
): string {
  return COLD_CARD_FALLBACK_EN[cardId];
}

/** Public URLs for the cold carousel. English only until the Spanish set is complete. */
export function coldOnboardingCarouselImageUrls(
  appUrl: string = env.APP_URL,
): string[] {
  return COLD_ONBOARDING_CARDS.map((card) =>
    new URL(
      `/onboarding/imessage/en/${card.file}`,
      appUrl.endsWith("/") ? appUrl : `${appUrl}/`,
    ).toString(),
  );
}

export function onboardingCardAt(index: number) {
  return ONBOARDING_CARDS[index] ?? null;
}

export function onboardingFallbackReply(
  cardId: OnboardingCardId,
  preferredLanguage: string | null | undefined,
): string {
  if (preferredLanguage === "es") return FALLBACK_ES[cardId];
  return FALLBACK_EN[cardId];
}

/** Public HTTPS URLs Blooio can fetch. Spanish only when the provider prefers es. */
export function onboardingCarouselImageUrls(
  preferredLanguage: string | null | undefined,
  appUrl: string = env.APP_URL,
): string[] {
  const locale = preferredLanguage === "es" ? "es" : "en";
  return ONBOARDING_CARDS.map((card) => {
    const url = new URL(
      `/onboarding/imessage/${locale}/${card.file}`,
      appUrl.endsWith("/") ? appUrl : `${appUrl}/`,
    );
    return url.toString();
  });
}

export function buildImessageGreeting(
  firstName: string,
  preferredLanguage?: string | null,
): string {
  const name = firstName.trim();
  if (preferredLanguage === "es") {
    return name
      ? `Hola ${name}, bienvenido a Village.`
      : "Hola, bienvenido a Village.";
  }
  return name ? `Hi ${name}, welcome to Village.` : "Hi, welcome to Village.";
}

export function readStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter(
    (item): item is string => typeof item === "string" && item.length > 0,
  );
}

/**
 * Which card was tapped.
 * One Blooio message (a real carousel) uses part_index / reacted_attachment.index.
 * Several message ids (separate bubbles) use the id's place in the send order.
 */
export function onboardingCardIndex(input: {
  messageId: string;
  carouselMessageSid: string | null;
  carouselMessageIds: unknown;
  partIndex: number | null;
  attachmentIndex: number | null;
  /** Number of cards in the carousel that was sent (defaults to the signed-up set). */
  cardCount?: number;
}): number | null {
  const cardCount = input.cardCount ?? ONBOARDING_CARDS.length;
  const ids = readStringArray(input.carouselMessageIds);
  const known =
    input.carouselMessageSid === input.messageId ||
    ids.includes(input.messageId);
  if (!known) return null;

  if (ids.length > 1) {
    const fromList = ids.indexOf(input.messageId);
    return fromList >= 0 && fromList < cardCount ? fromList : null;
  }

  const index = input.attachmentIndex ?? input.partIndex;
  if (index == null || index < 0 || index >= cardCount) return null;
  return index;
}

/** Classic like tapback, or a thumbs-up emoji reaction. Hearts and laughs do not count. */
export function isOnboardingThumbsUp(reaction: string): boolean {
  const bare = reaction.trim().replace(/^[+-]/, "");
  return bare === "like" || bare === "👍";
}
