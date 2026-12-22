/**
 * A quote form built from the owner's own list: each service with its price
 * or range, a short note ("plus material"), and optional sizes that each carry
 * their own range. The four trade quizzes (src/lib/marketing/trade-landing.ts)
 * stay for the ad pages; this is for everyone whose work doesn't fit them.
 *
 * It runs through the same quiz runner, estimate shape and lead text as a
 * trade quiz: questions and line keys are generated from the list, and the
 * words come from the list itself instead of message files.
 */

import type {
  CentsRange,
  Estimate,
  EstimateLine,
  QuizAnswers,
  QuizDefinition,
  QuizQuestion,
  StartingTally,
} from "@/records/lib/marketing/trade-landing";
import { formatExactDollars } from "@/records/lib/quote-quiz/summary";

export const CUSTOM_QUIZ_LIMITS = {
  items: 20,
  sizes: 6,
  label: 60,
  sizeLabel: 40,
  note: 80,
} as const;

/** $100,000 per line is far past any residential job; anything above is a typo. */
const MAX_LINE_CENTS = 10_000_000;
const ID_RE = /^[a-z0-9]{1,12}$/;

/** Estimate line keys start with this, so lead text knows they are services. */
export const CUSTOM_LINE_PREFIX = "c_";
export const CUSTOM_SERVICES_QUESTION = "services";
const sizeQuestionId = (itemId: string) => `size_${itemId}`;

export type CustomQuizSize = { id: string; label: string; range: CentsRange };

export type CustomQuizItem = {
  id: string;
  label: string;
  /** Shown under the price: "plus material", "per visit". */
  note: string | null;
  /**
   * The price, or a low and high. [0, 0] means unpriced: the customer can pick
   * it and the owner prices it later, by text or after a walkthrough (see
   * `unpricedPricing`). Ignored when the item has sizes.
   */
  range: CentsRange;
  /** When set, the customer picks one and its range is used. */
  sizes: CustomQuizSize[];
};

/**
 * How the owner prices a service with no price: by text (the default) or
 * after a walkthrough of the job.
 */
export type UnpricedPricing = "text" | "walkthrough";

// A type alias (not an interface) so it stays assignable to Prisma JSON input.
export type CustomQuoteQuizConfig = {
  kind: "custom";
  items: CustomQuizItem[];
  checkServiceArea: boolean;
  /**
   * Stored only when "walkthrough": forms saved before this existed (and every
   * form that keeps the default) carry no key and read as "text".
   */
  unpricedPricing?: UnpricedPricing;
};

/** The form's pricing mode for unpriced services, defaulting to "text". */
export function unpricedPricingOf(config: { unpricedPricing?: unknown }): UnpricedPricing {
  return config.unpricedPricing === "walkthrough" ? "walkthrough" : "text";
}

/** The stored shape of a pricing mode: the key only when it is "walkthrough". */
export function unpricedPricingField(mode: unknown): { unpricedPricing?: "walkthrough" } {
  return mode === "walkthrough" ? { unpricedPricing: "walkthrough" } : {};
}

function parseRange(value: unknown): CentsRange | null {
  if (!Array.isArray(value) || value.length !== 2) return null;
  const [low, high] = value;
  if (!Number.isInteger(low) || !Number.isInteger(high)) return null;
  if (low < 0 || high < low || high > MAX_LINE_CENTS) return null;
  return [low, high];
}

function cleanText(value: unknown, max: number): string | null {
  if (typeof value !== "string") return null;
  const text = value.replace(/\s+/g, " ").trim().slice(0, max).trim();
  return text || null;
}

/**
 * A unique id: the given one when it is well formed and unused, else a new
 * random one. Never "the next free number": after a delete that would hand a
 * removed service's id to a new one, and a customer who loaded the old form
 * mid-quiz would be quoted for the wrong service.
 */
function claimId(wanted: unknown, used: Set<string>, prefix: string): string {
  if (typeof wanted === "string" && ID_RE.test(wanted) && !used.has(wanted)) {
    used.add(wanted);
    return wanted;
  }
  for (;;) {
    const id = `${prefix}${Math.random().toString(36).slice(2, 10)}`;
    if (ID_RE.test(id) && !used.has(id)) {
      used.add(id);
      return id;
    }
  }
}

/**
 * Read a stored or submitted custom quiz. Items without a name, or with a bad
 * price and no sizes, are dropped. Null when nothing usable is left.
 */
export function parseCustomQuizConfig(raw: unknown): CustomQuoteQuizConfig | null {
  if (!raw || typeof raw !== "object") return null;
  const { kind, items, checkServiceArea, unpricedPricing } = raw as Record<string, unknown>;
  if (kind !== "custom" || !Array.isArray(items)) return null;

  const usedItems = new Set<string>();
  const out: CustomQuizItem[] = [];
  for (const entry of items.slice(0, CUSTOM_QUIZ_LIMITS.items)) {
    if (!entry || typeof entry !== "object") continue;
    const item = entry as Record<string, unknown>;
    const label = cleanText(item.label, CUSTOM_QUIZ_LIMITS.label);
    if (!label) continue;

    const usedSizes = new Set<string>();
    const sizes: CustomQuizSize[] = [];
    if (Array.isArray(item.sizes)) {
      for (const s of item.sizes.slice(0, CUSTOM_QUIZ_LIMITS.sizes)) {
        if (!s || typeof s !== "object") continue;
        const size = s as Record<string, unknown>;
        const sizeLabel = cleanText(size.label, CUSTOM_QUIZ_LIMITS.sizeLabel);
        const range = parseRange(size.range);
        if (!sizeLabel || !range) continue;
        sizes.push({ id: claimId(size.id, usedSizes, "s"), label: sizeLabel, range });
      }
    }
    const range = parseRange(item.range);
    if (sizes.length === 0 && !range) continue;
    out.push({
      id: claimId(item.id, usedItems, "i"),
      label,
      note: cleanText(item.note, CUSTOM_QUIZ_LIMITS.note),
      range: sizes.length > 0 ? sizesSpan(sizes) : range!,
      sizes,
    });
  }
  if (out.length === 0) return null;
  return {
    kind: "custom",
    items: out,
    checkServiceArea: checkServiceArea === true,
    ...unpricedPricingField(unpricedPricing),
  };
}

function sizesSpan(sizes: CustomQuizSize[]): CentsRange {
  return [Math.min(...sizes.map((s) => s.range[0])), Math.max(...sizes.map((s) => s.range[1]))];
}

export function customQuizQuestions(config: CustomQuoteQuizConfig): QuizQuestion[] {
  const services: QuizQuestion = {
    id: CUSTOM_SERVICES_QUESTION,
    multi: true,
    options: config.items.map((item) => ({ id: item.id, hasSub: true })),
  };
  const sizeQuestions: QuizQuestion[] = config.items
    .filter((item) => item.sizes.length > 0)
    .map((item) => ({
      id: sizeQuestionId(item.id),
      visibleWhen: { question: CUSTOM_SERVICES_QUESTION, includes: item.id },
      options: item.sizes.map((size) => ({ id: size.id, hasSub: true })),
    }));
  return [services, ...sizeQuestions];
}

/**
 * One line per picked service, in the owner's order. Unpriced services stay
 * on the estimate at $0 so the owner sees them; they add nothing.
 */
export function estimateCustomQuiz(config: CustomQuoteQuizConfig, answers: QuizAnswers): Estimate {
  const raw = answers[CUSTOM_SERVICES_QUESTION];
  const picked = new Set(Array.isArray(raw) ? raw : typeof raw === "string" ? [raw] : []);
  const lines: EstimateLine[] = [];
  for (const item of config.items) {
    if (!picked.has(item.id)) continue;
    if (item.sizes.length > 0) {
      const sizeId = answers[sizeQuestionId(item.id)];
      const size = item.sizes.find((s) => s.id === sizeId);
      if (size)
        lines.push({ key: `${CUSTOM_LINE_PREFIX}${item.id}_${size.id}`, range: size.range });
    } else {
      lines.push({ key: `${CUSTOM_LINE_PREFIX}${item.id}`, range: item.range });
    }
  }
  const total: CentsRange = [
    lines.reduce((sum, l) => sum + l.range[0], 0),
    lines.reduce((sum, l) => sum + l.range[1], 0),
  ];
  return { lines, discountPct: 0, total };
}

/**
 * The running "Starting at" line for the services checklist: the low end of
 * each picked service (a service with sizes uses its lowest size), and how
 * many picks are unpriced (priced by text or after a walkthrough), which add
 * nothing.
 */
export function customStartingTally(
  config: CustomQuoteQuizConfig,
  picked: readonly string[],
): StartingTally {
  const chosen = new Set(picked);
  let cents = 0;
  let byText = 0;
  for (const item of config.items) {
    if (!chosen.has(item.id)) continue;
    if (item.range[1] === 0) byText += 1;
    else cents += item.range[0];
  }
  return unpricedPricingOf(config) === "walkthrough"
    ? { cents, byText, walkthrough: true }
    : { cents, byText };
}

/** The item (and size) an estimate line key names, or null. */
export function customLineParts(
  config: CustomQuoteQuizConfig,
  key: string,
): { item: CustomQuizItem; size: CustomQuizSize | null } | null {
  if (!key.startsWith(CUSTOM_LINE_PREFIX)) return null;
  const [itemId, sizeId] = key.slice(CUSTOM_LINE_PREFIX.length).split("_");
  const item = config.items.find((i) => i.id === itemId);
  if (!item) return null;
  const size = sizeId ? (item.sizes.find((s) => s.id === sizeId) ?? null) : null;
  return { item, size };
}

/** Message lookups for the generic words, scoped to `QuoteQuiz.custom`. */
export type CustomQuizTranslator = (
  key:
    | "servicesTitle"
    | "servicesHelp"
    | "sizeTitle"
    | "sizeHelp"
    | "priceByText"
    | "priceAfterWalkthrough"
    | "from"
    | "range",
  values?: Record<string, string>,
) => string;

/** "$150", "$150 to $500", "Price by text" or "Priced after a walkthrough". */
export function customPriceText(
  range: CentsRange,
  tc: CustomQuizTranslator,
  mode: UnpricedPricing = "text",
): string {
  if (range[1] === 0) return tc(mode === "walkthrough" ? "priceAfterWalkthrough" : "priceByText");
  if (range[0] === range[1]) return formatExactDollars(range[0]);
  return tc("range", {
    low: formatExactDollars(range[0]),
    high: formatExactDollars(range[1]),
  });
}

function itemSub(item: CustomQuizItem, tc: CustomQuizTranslator, mode: UnpricedPricing): string {
  const price =
    item.sizes.length > 0
      ? tc("from", { price: formatExactDollars(item.range[0]) })
      : customPriceText(item.range, tc, mode);
  return item.note ? `${price}, ${item.note}` : price;
}

/**
 * The quiz's words, looked up by the same keys a trade quiz uses under
 * `landing.trade.<messageKey>`, so the runner and the lead text need no
 * second code path.
 */
export function customQuizCopy(
  config: CustomQuoteQuizConfig,
  tc: CustomQuizTranslator,
): (key: string) => string {
  const byId = new Map(config.items.map((item) => [item.id, item]));
  const mode = unpricedPricingOf(config);
  return (key: string) => {
    const parts = key.split(".");
    if (parts[0] === "lines" && parts[1]) {
      const found = customLineParts(config, parts[1]);
      if (!found) return parts[1];
      return found.size ? `${found.item.label}, ${found.size.label}` : found.item.label;
    }
    if (parts[0] !== "questions" || !parts[1]) return key;
    const questionId = parts[1];
    if (questionId === CUSTOM_SERVICES_QUESTION) {
      if (parts[2] === "title") return tc("servicesTitle");
      if (parts[2] === "help") return tc("servicesHelp");
      const item = parts[2] === "options" && parts[3] ? byId.get(parts[3]) : undefined;
      if (!item) return key;
      return parts[4] === "sub" ? itemSub(item, tc, mode) : item.label;
    }
    const item = questionId.startsWith("size_") ? byId.get(questionId.slice(5)) : undefined;
    if (!item) return key;
    if (parts[2] === "title") return tc("sizeTitle", { service: item.label });
    if (parts[2] === "help") return tc("sizeHelp");
    const size =
      parts[2] === "options" && parts[3] ? item.sizes.find((s) => s.id === parts[3]) : undefined;
    if (!size) return key;
    return parts[4] === "sub" ? customPriceText(size.range, tc, mode) : size.label;
  };
}

/** Lowercase service name for the customer's text-back ("leaf cleanup"). */
export function customShortLabel(config: CustomQuoteQuizConfig, key: string): string | null {
  const found = customLineParts(config, key);
  if (!found) return null;
  const label = found.item.label;
  return label.charAt(0).toLowerCase() + label.slice(1);
}

/** What the quiz runner needs to show this list. */
export function customQuizDefinition(
  config: CustomQuoteQuizConfig,
  tc: CustomQuizTranslator,
): QuizDefinition {
  return {
    questions: customQuizQuestions(config),
    estimate: (answers) => estimateCustomQuiz(config, answers),
    copy: customQuizCopy(config, tc),
    showUnpriced: true,
    unpricedPricing: unpricedPricingOf(config),
    startingTally: (questionId, picked) =>
      questionId === CUSTOM_SERVICES_QUESTION ? customStartingTally(config, picked) : null,
  };
}
