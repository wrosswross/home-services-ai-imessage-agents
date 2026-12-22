import { describe, expect, it } from "vitest";

import { parseCaptureSnapshot } from "@/records/lib/forms/capture-snapshot";
import { TRADE_LANDINGS } from "@/records/lib/marketing/trade-landing";
import {
  defaultQuoteQuizConfig,
  estimateQuote,
  isQuizComplete,
  parseQuoteQuizConfig,
  sanitizeQuizAnswers,
  type TradeQuoteQuizConfig,
} from "@/records/lib/quote-quiz/config";

const PW = defaultQuoteQuizConfig("pressure-washing");
import { describeQuoteEstimate } from "@/records/lib/quote-quiz/summary";

describe("parseQuoteQuizConfig", () => {
  it("keeps valid provider prices, drops unknown keys, and backfills bad ones", () => {
    const config = parseQuoteQuizConfig({
      trade: "pressure-washing",
      prices: { house2: [40000, 52000], drive2: [30000, 10000], bogus: [1, 2] },
    }) as TradeQuoteQuizConfig | null;
    expect(config?.prices.house2).toEqual([40000, 52000]);
    expect(config?.prices.drive2).toEqual(TRADE_LANDINGS["pressure-washing"].defaultPrices.drive2);
    expect(config?.prices).not.toHaveProperty("bogus");
    expect(Object.keys(config!.prices)).toEqual(
      Object.keys(TRADE_LANDINGS["pressure-washing"].defaultPrices),
    );
  });

  it("keeps the service area check off unless the owner turned it on", () => {
    expect(defaultQuoteQuizConfig("pressure-washing").checkServiceArea).toBe(false);
    // Quizzes saved before the setting existed read as off.
    expect(parseQuoteQuizConfig({ trade: "pressure-washing" })?.checkServiceArea).toBe(false);
    expect(
      parseQuoteQuizConfig({ trade: "pressure-washing", checkServiceArea: "yes" })
        ?.checkServiceArea,
    ).toBe(false);
    const on = parseQuoteQuizConfig({ trade: "pressure-washing", checkServiceArea: true });
    expect(on?.checkServiceArea).toBe(true);
    expect(parseCaptureSnapshot({ headline: "Hi", quiz: on }).quiz?.checkServiceArea).toBe(true);
  });

  it("rejects unknown trades and junk", () => {
    expect(parseQuoteQuizConfig({ trade: "plumbing" })).toBeNull();
    expect(parseQuoteQuizConfig("x")).toBeNull();
  });

  it("survives a capture snapshot round trip, and plain forms stay quiz-free", () => {
    const quiz = defaultQuoteQuizConfig("junk-hauling");
    expect(parseCaptureSnapshot({ headline: "Hi", quiz }).quiz).toEqual(quiz);
    expect(parseCaptureSnapshot({ headline: "Hi" })).not.toHaveProperty("quiz");
  });
});

describe("sanitizeQuizAnswers and estimateQuote", () => {
  it("prices with the provider's table, ignoring answers the quiz can't produce", () => {
    const config = parseQuoteQuizConfig({
      trade: "pressure-washing",
      prices: { house2: [40000, 50000], drive2: [20000, 30000] },
    })!;
    const answers = sanitizeQuizAnswers(PW, {
      surfaces: ["house", "driveway", "spaceship"],
      stories: "2",
      drive: "2",
      when: "asap",
      injected: "1",
    });
    expect(answers).toEqual({
      surfaces: ["house", "driveway"],
      stories: "2",
      drive: "2",
      when: "asap",
    });
    expect(isQuizComplete(PW, answers)).toBe(true);
    // (40000 + 20000) * 0.9 and (50000 + 30000) * 0.9
    expect(estimateQuote(config, answers).total).toEqual([54000, 72000]);
  });

  it("drops answers to questions that aren't shown and flags incomplete quizzes", () => {
    const answers = sanitizeQuizAnswers(PW, { surfaces: ["patio"], stories: "2" });
    expect(answers).toEqual({ surfaces: ["patio"] });
    expect(isQuizComplete(PW, answers)).toBe(false);
  });

  it("scales detailing from the car price the provider sets", () => {
    const config = parseQuoteQuizConfig({
      trade: "auto-detailing",
      prices: { full_car: [20000, 25000] },
    })!;
    const est = estimateQuote(config, {
      vehicle: "suv",
      pkg: "full",
      cond: "clean",
      where: "home",
    });
    expect(est.lines).toEqual([{ key: "full_suv", range: [24000, 30000] }]);
  });
});

describe("describeQuoteEstimate", () => {
  it("writes one plain line for the provider's inbox", () => {
    const text = describeQuoteEstimate(
      {
        lines: [
          { key: "house2", range: [35000, 45000] },
          { key: "drive2", range: [15000, 20000] },
        ],
        discountPct: 10,
        total: [45000, 58500],
      },
      (key) => ({ house2: "House wash, 2 stories", drive2: "Driveway, 2 cars wide" })[key] ?? key,
    );
    expect(text).toBe(
      "Instant quote: $450 to $585. House wash, 2 stories ($350 to $450); Driveway, 2 cars wide ($150 to $200); 10% bundle discount.",
    );
  });
});
