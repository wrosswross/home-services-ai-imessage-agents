import { describeLeadSource, type LeadSourceSummary } from "@/records/lib/leads/lead-source-label";
import {
  TRADE_LANDINGS,
  visibleQuestions,
  type Estimate,
  type QuizAnswers,
  type QuizQuestion,
  type TradeLandingSlug,
} from "@/records/lib/marketing/trade-landing";
import { isServiceLineKey } from "@/records/lib/quote-quiz/service-labels";
import type { StorefrontAttribution } from "@/records/lib/storefront/attribution";

/**
 * Structured lead fields sent to the messaging side next to the free-text `body`
 * on POST /api/inbox/storefront-lead, so the owner's new-lead text can say
 * "New lead: house wash, 2 stories. Sarah M. (404) 555-0142. 742 Ponce de
 * Leon Ave NE, Atlanta. From Instagram ad (spring-house-wash)." instead of
 * re-parsing the body. Additive: comms still reads `body` from older senders.
 * Contract mirror: The messaging side `src/lib/lead-alerts/lead-details.ts`.
 */
export type StorefrontLeadDetails = {
  service?: string;
  answers?: Array<{ question: string; answer: string }>;
  estimate?: { lowCents: number; highCents: number };
  timing?: string;
  address?: { line1?: string; city?: string; state?: string; zip?: string };
  source: LeadSourceSummary;
  message?: string;
};

/**
 * Translator scoped to `landing.trade.<messageKey>` (English for the owner).
 * A custom quiz passes its own lookup with the same keys (customQuizCopy).
 */
export type TradeTranslator = (key: string) => string;

export type QuizForDetails = {
  /** Null for a custom quiz, which passes its `questions` instead. */
  trade: TradeLandingSlug | null;
  questions?: readonly QuizQuestion[];
  answers: QuizAnswers;
  estimate: Estimate;
};

/** Area from the quote quiz's "Where's the job?" step (service-area PR). */
export type LeadArea = { city?: string | null; state?: string | null; zip?: string | null };

// Comms caps the headline at 120 characters; leave room for " + 2 more".
const SERVICE_MAX = 100;
const ANSWERS_MAX = 16;
// The question whose answer is the customer's timing, on every trade that has one.
const TIMING_QUESTION = "when";

const lowerFirst = (text: string): string =>
  /^[A-Z][a-z]/.test(text) ? text.charAt(0).toLowerCase() + text.slice(1) : text;

const clean = (value: string | null | undefined, max: number): string | undefined => {
  const trimmed = value?.trim();
  return trimmed ? trimmed.slice(0, max) : undefined;
};

/**
 * "house wash, 2 stories + driveway, 2 cars wide" from the estimate lines,
 * skipping modifiers (bundle discount, frequency, carry distance).
 */
export function quizServiceHeadline(
  estimate: Pick<Estimate, "lines">,
  t: TradeTranslator,
): string | null {
  const labels = estimate.lines
    .filter((line) => isServiceLineKey(line.key))
    .map((line) => lowerFirst(t(`lines.${line.key}`).trim()))
    .filter(Boolean);
  if (labels.length === 0) return null;
  const all = labels.join(" + ");
  if (all.length <= SERVICE_MAX) return all;
  const first = labels[0]!.slice(0, SERVICE_MAX);
  return labels.length > 1 ? `${first} + ${labels.length - 1} more` : first;
}

/** Every answered quiz question as readable English, in quiz order. */
export function quizAnswerRows(
  questions: readonly QuizQuestion[],
  answers: QuizAnswers,
  t: TradeTranslator,
): Array<{ question: string; answer: string }> {
  const rows: Array<{ question: string; answer: string }> = [];
  for (const question of visibleQuestions({ questions }, answers)) {
    const value = answers[question.id];
    const ids = Array.isArray(value) ? value : typeof value === "string" ? [value] : [];
    if (ids.length === 0) continue;
    const answer = ids
      .map((id) => t(`questions.${question.id}.options.${id}.label`))
      .join(", ")
      .slice(0, 200);
    rows.push({ question: t(`questions.${question.id}.title`).slice(0, 160), answer });
  }
  return rows.slice(0, ANSWERS_MAX);
}

function timingAnswer(answers: QuizAnswers, t: TradeTranslator): string | undefined {
  const value = answers[TIMING_QUESTION];
  return typeof value === "string"
    ? clean(t(`questions.${TIMING_QUESTION}.options.${value}.label`), 80)
    : undefined;
}

/** Tolerant read of the quiz area body field: `{ city | town, state, zip }`. */
export function readLeadArea(raw: unknown): LeadArea | null {
  if (!raw || typeof raw !== "object") return null;
  const { city, town, state, zip } = raw as Record<string, unknown>;
  const pick = (value: unknown, max: number) =>
    typeof value === "string" && value.trim() && value.trim().length <= max ? value.trim() : null;
  const area = {
    city: pick(city, 100) ?? pick(town, 100),
    state: pick(state, 40),
    zip: typeof zip === "string" && /^\d{5}$/.test(zip.trim()) ? zip.trim() : null,
  };
  return area.city || area.zip ? area : null;
}

export function buildStorefrontLeadDetails(input: {
  quiz?: QuizForDetails | null;
  /** Scoped to `landing.trade.<messageKey>`; required when `quiz` is set. */
  t?: TradeTranslator;
  selectedServiceName?: string | null;
  message?: string | null;
  address?: {
    addressLine1?: string | null;
    city?: string | null;
    state?: string | null;
    zip?: string | null;
  } | null;
  area?: LeadArea | null;
  attribution: StorefrontAttribution;
}): StorefrontLeadDetails {
  const details: StorefrontLeadDetails = { source: describeLeadSource(input.attribution) };

  if (input.quiz && input.t) {
    const headline = quizServiceHeadline(input.quiz.estimate, input.t);
    if (headline) details.service = headline;
    const questions =
      input.quiz.questions ?? (input.quiz.trade ? TRADE_LANDINGS[input.quiz.trade].questions : []);
    const answers = quizAnswerRows(questions, input.quiz.answers, input.t);
    if (answers.length > 0) details.answers = answers;
    const [lowCents, highCents] = input.quiz.estimate.total;
    // On an owner's own list a $0 total means everything is price by text:
    // the owner's alert shouldn't read "Estimate shown: $0".
    if (input.quiz.trade !== null || highCents > 0) details.estimate = { lowCents, highCents };
    const timing = timingAnswer(input.quiz.answers, input.t);
    if (timing) details.timing = timing;
  } else {
    const service = clean(input.selectedServiceName, SERVICE_MAX);
    if (service) details.service = service;
  }

  const street = input.address;
  if (street?.addressLine1 || street?.city || street?.zip) {
    details.address = {
      line1: clean(street.addressLine1, 200),
      city: clean(street.city, 100),
      state: clean(street.state, 40),
      zip: clean(street.zip, 10),
    };
  } else if (input.area) {
    details.address = {
      city: clean(input.area.city, 100),
      state: clean(input.area.state, 40),
      zip: clean(input.area.zip, 10),
    };
  }
  if (details.address) {
    details.address = Object.fromEntries(
      Object.entries(details.address).filter(([, value]) => value !== undefined),
    ) as StorefrontLeadDetails["address"];
  }

  const message = clean(input.message, 2000);
  if (message) details.message = message;

  return details;
}
