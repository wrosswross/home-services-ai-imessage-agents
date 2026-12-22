/**
 * Per-trade ad landing pages (/for/[trade]).
 *
 * Everything that differs by trade and is not copy lives here: the demo quote
 * quiz (questions, options, starter prices in cents, and how answers become
 * an estimate), the keyword a visitor texts to Vinny, and the photos. Copy
 * lives in i18n under `landing.trade.<messageKey>`.
 *
 * The keywords must match AD_KEYWORDS in the messaging side
 * (src/lib/first-session/ad-keyword.ts). A text that is exactly one of those
 * words skips the role question and seeds the signup draft with the trade.
 *
 * The landing quiz is a demo priced with DEFAULT_PRICES. The same questions
 * and estimate functions power each provider's live quote quiz
 * (src/lib/quote-quiz), priced with the provider's own PriceTable.
 */

export const TRADE_LANDING_SLUGS = [
  "pressure-washing",
  "auto-detailing",
  "junk-hauling",
  "landscaping",
] as const;
export type TradeLandingSlug = (typeof TRADE_LANDING_SLUGS)[number];

export function isTradeLandingSlug(value: string | null | undefined): value is TradeLandingSlug {
  return typeof value === "string" && (TRADE_LANDING_SLUGS as readonly string[]).includes(value);
}

export type Cents = number;
export type CentsRange = readonly [Cents, Cents];

export interface QuizOption {
  id: string;
  /** Shows a second line of copy (`options.<id>.sub`). */
  hasSub?: boolean;
}

export interface QuizQuestion {
  id: string;
  multi?: boolean;
  /** Multi-select that may be skipped ("None of these"). */
  optional?: boolean;
  options: readonly QuizOption[];
  /**
   * Conditional question, shown when the earlier answer includes any of these
   * option ids. It stays counted until the answer it depends on is in, so
   * "Question 1 of 4" does not change under the visitor mid-quiz.
   */
  visibleWhen?: { question: string; includes: string | readonly string[] };
}

export type QuizAnswers = Record<string, string | string[] | undefined>;

/**
 * Low/high cents per line key. Keys are the same as EstimateLine keys (and the
 * `landing.trade.<messageKey>.lines.<key>` labels), so one editor can show any
 * trade's table. Auto detailing stores the car price; SUV and 3-row are
 * derived with AD_SIZE_PCT.
 */
export type PriceTable = Readonly<Record<string, CentsRange>>;

export interface EstimateLine {
  /** i18n key under `landing.trade.<messageKey>.lines`. */
  key: string;
  range: CentsRange;
}

export interface Estimate {
  lines: EstimateLine[];
  /** Whole-percent bundle discount applied to the total, or 0. */
  discountPct: number;
  total: CentsRange;
}

export interface PriceRow {
  /** i18n key under `landing.trade.<messageKey>.prices.rows`. */
  key: string;
  /** Null when the row shows a copy value instead (`rows.<key>.value`, e.g. "x1.2"). */
  low: Cents | null;
  high: Cents | null;
  /** Shown with a leading "+" (add-on fees). */
  addOn?: boolean;
}

export interface TradeLandingConfig {
  slug: TradeLandingSlug;
  messageKey: "pressureWashing" | "autoDetailing" | "junkHauling" | "landscaping";
  /** Two-letter code used in ad names and refs (`pw_a_feed`). */
  code: "pw" | "ad" | "jh" | "ls";
  /** Exactly one of the messaging side AD_KEYWORDS. */
  keyword: "WASH" | "DETAIL" | "JUNK" | "MOW";
  heroImage: string;
  /** CSS object-position for the hero photo. */
  heroFocus: string;
  glyph: string;
  questions: readonly QuizQuestion[];
  priceRows: readonly PriceRow[];
  /** Starter prices, in display order. A provider's quiz overrides any key. */
  defaultPrices: PriceTable;
  estimate(answers: QuizAnswers, prices?: PriceTable): Estimate;
}

/**
 * What the quiz runner needs: the questions, the estimate, and where the words
 * come from. A trade config is one (copy from `landing.trade.<messageKey>`); a
 * provider's own list builds one with `copy` (src/lib/quote-quiz/custom.ts).
 */
export interface QuizDefinition {
  questions: readonly QuizQuestion[];
  estimate(answers: QuizAnswers, prices?: PriceTable): Estimate;
  messageKey?: TradeLandingConfig["messageKey"];
  /** Words looked up by the same keys as `landing.trade.<messageKey>`. */
  copy?: (key: string) => string;
  /** Keep $0 options (unpriced) instead of hiding them as turned off. */
  showUnpriced?: boolean;
  /**
   * How the owner prices the $0 options this keeps: by text (the default) or
   * after a walkthrough. Only an owner's own list sets this.
   */
  unpricedPricing?: "text" | "walkthrough";
  /**
   * The running "Starting at" line under a checklist: the low end of what is
   * picked, and how many picks are priced by text. Null for a question that
   * has no such line. Only an owner's own list sets this.
   */
  startingTally?: (questionId: string, picked: readonly string[]) => StartingTally | null;
}

/**
 * Low end of the picked services, in cents, plus the unpriced picks. `byText`
 * counts them either way; `walkthrough` says they are priced after a
 * walkthrough rather than by text.
 */
export interface StartingTally {
  cents: Cents;
  byText: number;
  walkthrough?: boolean;
}

const asList = (v: string | string[] | undefined): string[] =>
  Array.isArray(v) ? v : typeof v === "string" ? [v] : [];
const asOne = (v: string | string[] | undefined): string | undefined =>
  typeof v === "string" ? v : undefined;

function sumLines(lines: EstimateLine[], discountPct = 0): CentsRange {
  const lo = lines.reduce((s, l) => s + l.range[0], 0);
  const hi = lines.reduce((s, l) => s + l.range[1], 0);
  const keep = (100 - discountPct) / 100;
  return [Math.round(lo * keep), Math.round(hi * keep)];
}

/** A landing price row read from the trade's table, so the two cannot drift. */
function priceRow(
  table: PriceTable,
  tableKey: string,
  { key = tableKey, addOn }: { key?: string; addOn?: boolean } = {},
): PriceRow {
  const range = table[tableKey];
  if (!range) throw new Error(`trade landing: no price for ${tableKey}`);
  return { key, low: range[0], high: range[1], ...(addOn ? { addOn } : {}) };
}

/* ------------------------------ Pressure washing ------------------------------ */

export const PW_PRICES: PriceTable = {
  house1: [30000, 40000],
  house2: [42500, 55000],
  house3: [57500, 72500],
  drive1: [12000, 17500],
  drive2: [17500, 25000],
  drive3: [27500, 35000],
  patio: [12000, 20000],
  deck: [20000, 32500],
  roof: [47500, 77500],
};

export function estimatePressureWashing(
  answers: QuizAnswers,
  prices: PriceTable = PW_PRICES,
): Estimate {
  const surfaces = asList(answers.surfaces);
  const lines: EstimateLine[] = [];
  const add = (key: string) => {
    const range = prices[key];
    if (range) lines.push({ key, range });
  };
  const stories = asOne(answers.stories);
  if (surfaces.includes("house") && stories) add(`house${stories}`);
  const drive = asOne(answers.drive);
  if (surfaces.includes("driveway") && drive) add(`drive${drive}`);
  for (const id of ["patio", "deck", "roof"] as const) {
    if (surfaces.includes(id)) add(id);
  }
  const discountPct = lines.length >= 2 ? 10 : 0;
  return { lines, discountPct, total: sumLines(lines, discountPct) };
}

/* ------------------------------- Auto detailing ------------------------------- */

export const AD_PRICES: PriceTable = {
  ext_car: [9500, 13000],
  int_car: [14500, 20000],
  full_car: [22500, 30000],
  cond_normal: [0, 2500],
  cond_rough: [5000, 9000],
};
/** Size multiplier in percent, so the math stays in integers. */
export const AD_SIZE_PCT: Record<string, number> = { car: 100, suv: 120, big: 140 };

export function estimateAutoDetailing(
  answers: QuizAnswers,
  prices: PriceTable = AD_PRICES,
): Estimate {
  const lines: EstimateLine[] = [];
  const pkg = asOne(answers.pkg);
  const vehicle = asOne(answers.vehicle);
  const base = pkg ? prices[`${pkg}_car`] : undefined;
  const pct = vehicle ? AD_SIZE_PCT[vehicle] : undefined;
  if (base && pct) {
    lines.push({
      key: `${pkg}_${vehicle}`,
      range: [Math.round((base[0] * pct) / 100), Math.round((base[1] * pct) / 100)],
    });
  }
  const condition = asOne(answers.cond);
  const extra = condition ? prices[`cond_${condition}`] : undefined;
  if (extra && extra[1] > 0) {
    lines.push({ key: `cond_${condition}`, range: extra });
  }
  return { lines, discountPct: 0, total: sumLines(lines) };
}

/* -------------------------------- Junk hauling -------------------------------- */

export const JH_PRICES: PriceTable = {
  load_few: [11500, 17500],
  load_bed: [20000, 30000],
  load_half: [35000, 47500],
  load_full: [60000, 77500],
  heavy_mattress: [3500, 5500],
  heavy_appliance: [5000, 7000],
  heavy_hottub: [17500, 30000],
  heavy_debris: [9000, 17500],
  carry_garage: [0, 3000],
  carry_inside: [3000, 6000],
  carry_stairs: [6000, 12000],
};

export function estimateJunkHauling(
  answers: QuizAnswers,
  prices: PriceTable = JH_PRICES,
): Estimate {
  const lines: EstimateLine[] = [];
  const add = (key: string, skipFree = false) => {
    const range = prices[key];
    if (range && !(skipFree && range[1] === 0)) lines.push({ key, range });
  };
  const load = asOne(answers.load);
  if (load) add(`load_${load}`);
  for (const id of asList(answers.heavy)) add(`heavy_${id}`);
  const spot = asOne(answers.spot);
  if (spot) add(`carry_${spot}`, true);
  return { lines, discountPct: 0, total: sumLines(lines) };
}

/* --------------------------------- Landscaping -------------------------------- */

/**
 * Starter prices from North Atlanta cost guides and installer price lists
 * (October 2026). Mowing is per visit by yard size; everything else is per job.
 */
export const LS_PRICES: PriceTable = {
  mow_small: [5500, 7000],
  mow_medium: [7000, 9500],
  mow_large: [10000, 14000],
  freq_biweekly: [1000, 2000],
  freq_once: [2500, 4000],
  straw_small: [22500, 30000],
  straw_medium: [27500, 35000],
  straw_large: [47500, 65000],
  mulch_small: [30000, 35000],
  mulch_medium: [55000, 72500],
  mulch_large: [107500, 145000],
  shrubs_few: [9000, 14500],
  shrubs_some: [14500, 25000],
  shrubs_lots: [25000, 40000],
  leaves_small: [20000, 32500],
  leaves_medium: [30000, 55000],
  leaves_large: [47500, 95000],
  cleanup: [17500, 35000],
  aerate_small: [12000, 20000],
  aerate_medium: [17500, 30000],
  aerate_large: [27500, 42500],
  // Fescue (cool-season) lawns are aerated and overseeded in the fall; UGA
  // Extension advises against overseeding Bermuda or zoysia for density.
  overseed_small: [17500, 30000],
  overseed_medium: [30000, 47500],
  overseed_large: [47500, 77500],
};

export function estimateLandscaping(
  answers: QuizAnswers,
  prices: PriceTable = LS_PRICES,
): Estimate {
  const picked = asList(answers.services);
  const lines: EstimateLine[] = [];
  const add = (key: string) => {
    const range = prices[key];
    if (range && range[1] > 0) lines.push({ key, range });
  };
  const lot = asOne(answers.lot);
  const beds = asOne(answers.beds);
  if (picked.includes("mow") && lot) {
    add(`mow_${lot}`);
    const freq = asOne(answers.freq);
    if (freq && freq !== "weekly") add(`freq_${freq}`);
  }
  if (picked.includes("straw") && beds) add(`straw_${beds}`);
  if (picked.includes("mulch") && beds) add(`mulch_${beds}`);
  const shrubs = asOne(answers.shrubs);
  if (picked.includes("shrubs") && shrubs) add(`shrubs_${shrubs}`);
  if (picked.includes("leaves") && lot) add(`leaves_${lot}`);
  if (picked.includes("cleanup")) add("cleanup");
  if (picked.includes("aerate") && lot) {
    add(`aerate_${lot}`);
    if (asOne(answers.grass) === "fescue") add(`overseed_${lot}`);
  }
  return { lines, discountPct: 0, total: sumLines(lines) };
}

/* ---------------------------------- Configs ----------------------------------- */

export const TRADE_LANDINGS: Record<TradeLandingSlug, TradeLandingConfig> = {
  "pressure-washing": {
    slug: "pressure-washing",
    messageKey: "pressureWashing",
    code: "pw",
    keyword: "WASH",
    heroImage: "/service-library/pressure-washing/PressureWashing_Driveway.webp",
    heroFocus: "center",
    glyph: "/service-glyphs/pressure-wash.png",
    questions: [
      {
        id: "surfaces",
        multi: true,
        options: [
          { id: "house", hasSub: true },
          { id: "driveway", hasSub: true },
          { id: "patio" },
          { id: "deck" },
          { id: "roof", hasSub: true },
        ],
      },
      {
        id: "stories",
        visibleWhen: { question: "surfaces", includes: "house" },
        options: [{ id: "1" }, { id: "2" }, { id: "3" }],
      },
      {
        id: "drive",
        visibleWhen: { question: "surfaces", includes: "driveway" },
        options: [{ id: "1" }, { id: "2" }, { id: "3" }],
      },
      { id: "when", options: [{ id: "asap" }, { id: "soon" }, { id: "month" }, { id: "price" }] },
    ],
    priceRows: [
      priceRow(PW_PRICES, "house1"),
      priceRow(PW_PRICES, "house2"),
      priceRow(PW_PRICES, "drive2"),
      priceRow(PW_PRICES, "patio"),
      priceRow(PW_PRICES, "roof"),
    ],
    defaultPrices: PW_PRICES,
    estimate: estimatePressureWashing,
  },
  "auto-detailing": {
    slug: "auto-detailing",
    messageKey: "autoDetailing",
    code: "ad",
    keyword: "DETAIL",
    heroImage: "/service-library/car-detailing/Car_Detailing_X5.webp",
    heroFocus: "30% center",
    glyph: "/service-glyphs/auto-detail.png",
    questions: [
      { id: "vehicle", options: [{ id: "car" }, { id: "suv" }, { id: "big" }] },
      {
        id: "pkg",
        options: [
          { id: "ext", hasSub: true },
          { id: "int", hasSub: true },
          { id: "full", hasSub: true },
        ],
      },
      { id: "cond", options: [{ id: "clean" }, { id: "normal", hasSub: true }, { id: "rough" }] },
      { id: "where", options: [{ id: "home" }, { id: "work" }, { id: "drop" }] },
    ],
    priceRows: [
      priceRow(AD_PRICES, "ext_car", { key: "ext" }),
      priceRow(AD_PRICES, "int_car", { key: "int" }),
      priceRow(AD_PRICES, "full_car", { key: "full" }),
      { key: "suv", low: null, high: null },
      priceRow(AD_PRICES, "cond_rough", { key: "pet", addOn: true }),
    ],
    defaultPrices: AD_PRICES,
    estimate: estimateAutoDetailing,
  },
  "junk-hauling": {
    slug: "junk-hauling",
    messageKey: "junkHauling",
    code: "jh",
    keyword: "JUNK",
    heroImage: "/landing-v2/services/junk-hauling.png",
    heroFocus: "center",
    glyph: "/service-glyphs/junk-haul.png",
    questions: [
      {
        id: "load",
        options: [
          { id: "few", hasSub: true },
          { id: "bed", hasSub: true },
          { id: "half", hasSub: true },
          { id: "full", hasSub: true },
        ],
      },
      {
        id: "heavy",
        multi: true,
        optional: true,
        options: [{ id: "mattress" }, { id: "appliance" }, { id: "hottub" }, { id: "debris" }],
      },
      {
        id: "spot",
        options: [{ id: "curb" }, { id: "garage" }, { id: "inside" }, { id: "stairs" }],
      },
      { id: "when", options: [{ id: "asap" }, { id: "soon" }, { id: "flex" }, { id: "price" }] },
    ],
    priceRows: [
      priceRow(JH_PRICES, "load_few", { key: "few" }),
      priceRow(JH_PRICES, "load_bed", { key: "bed" }),
      priceRow(JH_PRICES, "load_half", { key: "half" }),
      priceRow(JH_PRICES, "load_full", { key: "full" }),
      priceRow(JH_PRICES, "heavy_mattress", { key: "mattress", addOn: true }),
    ],
    defaultPrices: JH_PRICES,
    estimate: estimateJunkHauling,
  },
  landscaping: {
    slug: "landscaping",
    messageKey: "landscaping",
    code: "ls",
    keyword: "MOW",
    heroImage: "/service-library/landscaping/Landscaping_Mower.webp",
    heroFocus: "center",
    glyph: "/service-glyphs/lawn.png",
    questions: [
      {
        id: "services",
        multi: true,
        options: [
          { id: "mow", hasSub: true },
          { id: "straw", hasSub: true },
          { id: "mulch" },
          { id: "shrubs" },
          { id: "leaves" },
          { id: "cleanup", hasSub: true },
          { id: "aerate", hasSub: true },
        ],
      },
      {
        id: "lot",
        visibleWhen: { question: "services", includes: ["mow", "leaves", "aerate"] },
        options: [
          { id: "small", hasSub: true },
          { id: "medium", hasSub: true },
          { id: "large", hasSub: true },
        ],
      },
      {
        id: "freq",
        visibleWhen: { question: "services", includes: "mow" },
        options: [{ id: "weekly" }, { id: "biweekly" }, { id: "once" }],
      },
      {
        id: "beds",
        visibleWhen: { question: "services", includes: ["straw", "mulch"] },
        options: [
          { id: "small", hasSub: true },
          { id: "medium", hasSub: true },
          { id: "large", hasSub: true },
        ],
      },
      {
        id: "grass",
        visibleWhen: { question: "services", includes: "aerate" },
        options: [{ id: "fescue", hasSub: true }, { id: "warm", hasSub: true }, { id: "unsure" }],
      },
      {
        id: "shrubs",
        visibleWhen: { question: "services", includes: "shrubs" },
        options: [{ id: "few" }, { id: "some" }, { id: "lots" }],
      },
      { id: "when", options: [{ id: "asap" }, { id: "soon" }, { id: "flex" }, { id: "price" }] },
    ],
    priceRows: [
      priceRow(LS_PRICES, "mow_small"),
      priceRow(LS_PRICES, "straw_medium"),
      priceRow(LS_PRICES, "shrubs_few"),
      priceRow(LS_PRICES, "leaves_small"),
      priceRow(LS_PRICES, "aerate_small"),
    ],
    defaultPrices: LS_PRICES,
    estimate: estimateLandscaping,
  },
};

/**
 * Whether the owner prices this choice. An option whose price rows (`mulch`,
 * `mulch_small`, ...) are all $0 is one they turned off, so the quiz hides it.
 * Options with no rows of their own (lot size, frequency) always show.
 */
export function optionIsPriced(optionId: string, prices: PriceTable): boolean {
  const rows = Object.keys(prices).filter((k) => k === optionId || k.startsWith(`${optionId}_`));
  if (rows.length === 0) return true;
  return rows.some((k) => (prices[k]?.[1] ?? 0) > 0);
}

/** Questions the visitor will see, given what they've answered so far. */
export function visibleQuestions(
  config: Pick<QuizDefinition, "questions">,
  answers: QuizAnswers,
): QuizQuestion[] {
  return config.questions.filter((q) => {
    if (!q.visibleWhen) return true;
    const dep = answers[q.visibleWhen.question];
    if (dep === undefined) return true;
    const wanted = asList(dep);
    const any = q.visibleWhen.includes;
    return (typeof any === "string" ? [any] : any).some((id) => wanted.includes(id));
  });
}

/**
 * The `ref` a landing stamps on starts: the ad's utm_content when present
 * (`pw_a_feed`), else `<code>_lp` for organic visits. Slug-safe.
 */
export function landingRef(config: TradeLandingConfig, utmContent: string | null): string {
  const raw = (utmContent ?? `${config.code}_lp`).toLowerCase().replace(/[^a-z0-9_-]/g, "");
  return raw.slice(0, 40) || `${config.code}_lp`;
}
