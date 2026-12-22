// First-session copy for unknown inbound (SMS) and in-app empty chat.
// Channel is sms | app. Customer-facing language never says "provider" alone.

export type FirstSessionChannel = "sms" | "app";

export const FIRST_SESSION_FORK_QUESTION =
  "Hey, I'm Village. Are you a home service provider, or do you need work at your house?";

export const FIRST_SESSION_OPTION_HOME_SERVICE = "Yes, I run a home service";

export const FIRST_SESSION_OPTION_NEED_WORK = "No, I need work at my house";

export const FIRST_SESSION_SIGNUP_SCRIPT =
  "Got it. Sign up at village.example.com, then text us from the same phone you sign up with.";

/**
 * Poll title. The full question goes out as a text bubble first, so this stays
 * short and reads fine whether iMessage shows it in the poll or after it.
 */
export const FIRST_SESSION_POLL_TITLE = "Tap one";

// Cold provider pitch: demonstrate value before asking them to sign up.
// What Village does, for a provider whose trade we don't know. Ad keywords
// with a trade get their own line (ad-keyword-pitch.ts).
export const FIRST_SESSION_PROVIDER_PITCH_OPENER =
  "Nice. Village runs your home service business right from your texts: quotes, scheduling, and getting paid.";

export const FIRST_SESSION_PROVIDER_PITCH_INTRO = `${FIRST_SESSION_PROVIDER_PITCH_OPENER} Swipe through:`;

export const FIRST_SESSION_CONTACT_CARD_NOTE =
  "Save my contact so you always know it's Village.";

// The demo is a SAMPLE quote. In testing, "draft it with your business
// name on it" read as a real quote, so the agent kept asking a new signup for
// a customer they didn't have. Say sample, and say nothing reaches a customer.
export const FIRST_SESSION_SAMPLE_QUOTE_OFFER =
  "Tell me about a job and I'll draft a sample quote with your business name on it. Nothing goes to a customer.";

export const FIRST_SESSION_PROVIDER_PITCH_CTA =
  "Give any card a 👍 to try it. Or tell me about a job and I'll draft a sample quote with your business name on it. Nothing goes to a customer.";

/** SMS has no carousel, so the opener and the offer go out as one text. */
export function providerPitchSmsText(opener: string): string {
  return `${opener} Want to see it? ${FIRST_SESSION_SAMPLE_QUOTE_OFFER}`;
}

export const FIRST_SESSION_PROVIDER_PITCH_CTA_SMS = providerPitchSmsText(
  FIRST_SESSION_PROVIDER_PITCH_OPENER,
);

export const FIRST_SESSION_HOMEOWNER_ACK = "Got it. How can I help?";

export const FIRST_SESSION_NEED_WORK_SEED = "I need work at my house.";

export const FIRST_SESSION_APP_EMPTY_LINE =
  "I'm your Village assistant. Ask about today, a customer, or a quote.";

export type FirstSessionAppChip = {
  label: string;
  prompt: string;
};

export const FIRST_SESSION_APP_CHIPS: readonly FirstSessionAppChip[] = [
  { label: "Today", prompt: "What's on my schedule today?" },
  { label: "A customer", prompt: "Look up a customer" },
  { label: "A quote", prompt: "Draft a quote" },
];

/** Two short SMS bubbles: question, then numbered options. */
export function formatFirstSessionForkBubbles(): string[] {
  return [
    FIRST_SESSION_FORK_QUESTION,
    formatFirstSessionForkOptions(),
  ];
}

/** Options only, for when the question already went out as its own bubble. */
export function formatFirstSessionForkOptions(): string {
  return `1. ${FIRST_SESSION_OPTION_HOME_SERVICE}\n2. ${FIRST_SESSION_OPTION_NEED_WORK}`;
}

/** Numbered SMS fallback when iMessage poll is unavailable. */
export function formatFirstSessionForkSms(): string {
  return formatFirstSessionForkBubbles().join("\n\n");
}

export function firstSessionEmptyLine(channel: FirstSessionChannel): string {
  return channel === "app" ? FIRST_SESSION_APP_EMPTY_LINE : formatFirstSessionForkSms();
}
