/**
 * A provider's live quote quiz: the trade it asks about and the provider's own
 * prices. Stored as `quiz` on a CaptureForm snapshot, so the quiz is hosted at
 * /f/[formId], embeds with forms-embed.js, and lands in the inbox exactly like
 * any other capture form.
 *
 * Questions and estimate math are shared with the /for/[trade] landing demo
 * (src/lib/marketing/trade-landing.ts). Only the prices differ.
 */

import {
  TRADE_LANDINGS,
  isTradeLandingSlug,
  visibleQuestions,
  type CentsRange,
  type Estimate,
  type PriceTable,
  type QuizAnswers,
  type QuizQuestion,
  type TradeLandingSlug,
} from "@/records/lib/marketing/trade-landing";
import {
  customQuizQuestions,
  estimateCustomQuiz,
  parseCustomQuizConfig,
  type CustomQuoteQuizConfig,
} from "@/records/lib/quote-quiz/custom";

export type { CustomQuoteQuizConfig };

// A type alias (not an interface) so it stays assignable to Prisma JSON input.
export type TradeQuoteQuizConfig = {
  trade: TradeLandingSlug;
  prices: PriceTable;
  /**
   * Owner opt-in: open the quiz with "Where's the job?" and check the
   * provider's service area. Off unless the owner turns it on; quizzes saved
   * before this existed read as off.
   */
  checkServiceArea: boolean;
};

/** A trade quiz with the owner's prices, or the owner's own list of services. */
export type QuoteQuizConfig = TradeQuoteQuizConfig | CustomQuoteQuizConfig;

export function isCustomQuiz(config: QuoteQuizConfig): config is CustomQuoteQuizConfig {
  return (config as { kind?: unknown }).kind === "custom";
}

/** The trade a quiz asks about, or null for a custom list. */
export function quizTrade(config: QuoteQuizConfig): TradeLandingSlug | null {
  return isCustomQuiz(config) ? null : config.trade;
}

/** The questions this quiz can ask, in order. */
export function quizQuestions(config: QuoteQuizConfig): readonly QuizQuestion[] {
  return isCustomQuiz(config)
    ? customQuizQuestions(config)
    : TRADE_LANDINGS[config.trade].questions;
}

/** $100,000 per line is far past any residential job; anything above is a typo. */
const MAX_LINE_CENTS = 10_000_000;

export function defaultQuoteQuizConfig(trade: TradeLandingSlug): TradeQuoteQuizConfig {
  return { trade, prices: { ...TRADE_LANDINGS[trade].defaultPrices }, checkServiceArea: false };
}

function parseRange(value: unknown): CentsRange | null {
  if (!Array.isArray(value) || value.length !== 2) return null;
  const [low, high] = value;
  if (!Number.isInteger(low) || !Number.isInteger(high)) return null;
  if (low < 0 || high < low || high > MAX_LINE_CENTS) return null;
  return [low, high];
}

/**
 * Read a stored or submitted quiz config. Unknown price keys are dropped and
 * any missing or invalid one falls back to the default, so a stored quiz
 * always prices every answer.
 */
export function parseQuoteQuizConfig(raw: unknown): QuoteQuizConfig | null {
  if (!raw || typeof raw !== "object") return null;
  if ((raw as { kind?: unknown }).kind === "custom") return parseCustomQuizConfig(raw);
  const { trade, prices, checkServiceArea } = raw as {
    trade?: unknown;
    prices?: unknown;
    checkServiceArea?: unknown;
  };
  if (typeof trade !== "string" || !isTradeLandingSlug(trade)) return null;
  const given = prices && typeof prices === "object" ? (prices as Record<string, unknown>) : {};
  const out: Record<string, CentsRange> = {};
  for (const [key, fallback] of Object.entries(TRADE_LANDINGS[trade].defaultPrices)) {
    out[key] = parseRange(given[key]) ?? fallback;
  }
  return { trade, prices: out, checkServiceArea: checkServiceArea === true };
}

/**
 * Keep only answers the quiz could have produced: known questions that are
 * visible for these answers, and known option ids. Anything else a client
 * sends is ignored, so the server-side estimate can't be steered.
 */
export function sanitizeQuizAnswers(quiz: QuoteQuizConfig, raw: unknown): QuizAnswers {
  const input = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const config = { questions: quizQuestions(quiz) };
  const clean: QuizAnswers = {};
  for (const question of config.questions) {
    const allowed = new Set(question.options.map((o) => o.id));
    const value = input[question.id];
    if (question.multi) {
      if (!Array.isArray(value)) continue;
      const picked = [...new Set(value.filter((v): v is string => typeof v === "string"))].filter(
        (v) => allowed.has(v),
      );
      if (picked.length) clean[question.id] = picked;
    } else if (typeof value === "string" && allowed.has(value)) {
      clean[question.id] = value;
    }
  }
  const visible = new Set(visibleQuestions(config, clean).map((q) => q.id));
  for (const id of Object.keys(clean)) if (!visible.has(id)) delete clean[id];
  return clean;
}

export function estimateQuote(config: QuoteQuizConfig, answers: QuizAnswers): Estimate {
  if (isCustomQuiz(config)) return estimateCustomQuiz(config, answers);
  return TRADE_LANDINGS[config.trade].estimate(answers, config.prices);
}

/** Every question the customer must answer has an answer (optional multis may be empty). */
export function isQuizComplete(quiz: QuoteQuizConfig, answers: QuizAnswers): boolean {
  return visibleQuestions({ questions: quizQuestions(quiz) }, answers).every((q) => {
    const v = answers[q.id];
    if (q.multi) return q.optional || (Array.isArray(v) && v.length > 0);
    return typeof v === "string";
  });
}
