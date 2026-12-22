import { describe, expect, it } from "vitest";

import {
  estimateQuote,
  isCustomQuiz,
  isQuizComplete,
  parseQuoteQuizConfig,
  quizTrade,
  sanitizeQuizAnswers,
} from "@/records/lib/quote-quiz/config";
import {
  customQuizCopy,
  customQuizQuestions,
  customQuizDefinition,
  customShortLabel,
  customStartingTally,
  type CustomQuizTranslator,
  type CustomQuoteQuizConfig,
  unpricedPricingOf,
} from "@/records/lib/quote-quiz/custom";
import { describeQuoteEstimate } from "@/records/lib/quote-quiz/summary";
import { quoteServiceLabels } from "@/records/lib/quote-quiz/service-labels";
import { buildStorefrontLeadDetails } from "@/records/lib/leads/storefront-lead-details";

const tc: CustomQuizTranslator = (key, values) => {
  const words: Record<string, string> = {
    servicesTitle: "What do you need?",
    servicesHelp: "Pick everything you need.",
    sizeTitle: `${values?.service}: how big is the job?`,
    sizeHelp: "Pick the closest one.",
    priceByText: "Price by text",
    priceAfterWalkthrough: "Priced after a walkthrough",
    from: `from ${values?.price}`,
    range: `${values?.low} to ${values?.high}`,
  };
  return words[key]!;
};

// Matt Quinn's price sheet, as typed into the editor.
const MATT = {
  kind: "custom",
  items: [
    { id: "snow", label: "Snow removal", range: [3500, 3500] },
    { id: "salt", label: "Salt", range: [3500, 3500] },
    { id: "leaves", label: "Full leaf cleanup", range: [15000, 50000] },
    {
      id: "gutters",
      label: "Gutter cleaning",
      sizes: [
        { id: "one", label: "Single story", range: [15000, 15000] },
        { id: "two", label: "Two story", range: [20000, 20000] },
      ],
    },
    { id: "restain", label: "Deck restain", note: "plus material", range: [30000, 30000] },
    { id: "trees", label: "Tree trimming", range: [0, 0] },
  ],
};

const parse = (raw: unknown) => parseQuoteQuizConfig(raw) as CustomQuoteQuizConfig;

describe("parseQuoteQuizConfig for an owner's own list", () => {
  it("keeps the owner's services, prices, notes and sizes", () => {
    const config = parse(MATT);
    expect(isCustomQuiz(config)).toBe(true);
    expect(quizTrade(config)).toBeNull();
    expect(config.items.map((i) => i.label)).toEqual([
      "Snow removal",
      "Salt",
      "Full leaf cleanup",
      "Gutter cleaning",
      "Deck restain",
      "Tree trimming",
    ]);
    const gutters = config.items.find((i) => i.id === "gutters")!;
    expect(gutters.sizes.map((s) => s.range)).toEqual([
      [15000, 15000],
      [20000, 20000],
    ]);
    // A sized service spans its sizes, for the "from $150" label.
    expect(gutters.range).toEqual([15000, 20000]);
    expect(config.items.find((i) => i.id === "restain")!.note).toBe("plus material");
  });

  it("drops nameless or badly priced services, fixes ids, and keeps the area check off", () => {
    const config = parse({
      kind: "custom",
      items: [
        { id: "Bad Id!", label: "  Mulch  ", range: [5000, 9000] },
        { label: "", range: [100, 200] },
        { id: "x", label: "Backwards", range: [900, 100] },
        { id: "i1", label: "Duplicate id", range: [100, 100] },
      ],
    });
    expect(config.items.map((i) => i.label)).toEqual(["Mulch", "Duplicate id"]);
    // A bad id gets a fresh random one; a good one is kept.
    expect(config.items[0]!.id).toMatch(/^i[a-z0-9]{1,11}$/);
    expect(config.items[1]!.id).toBe("i1");
    expect(config.checkServiceArea).toBe(false);
  });

  it("never gives a new service the id of one that was deleted", () => {
    // Saved: i1 Salt, i2 Leaves. The owner deletes Salt and adds Tree trimming
    // with no id: it must not become i1, or an old form's "Salt" pick would
    // be quoted as tree trimming.
    const config = parse({
      kind: "custom",
      items: [
        { id: "i2", label: "Leaves", range: [100, 200] },
        { label: "Tree trimming", range: [0, 0] },
      ],
    });
    expect(config.items[1]!.id).not.toBe("i1");
    expect(config.items[1]!.id).not.toBe("i2");
  });

  it("is null when nothing usable is left", () => {
    expect(parseQuoteQuizConfig({ kind: "custom", items: [{ label: "" }] })).toBeNull();
    expect(parseQuoteQuizConfig({ kind: "custom", items: [] })).toBeNull();
  });
});

describe("running an owner's own list", () => {
  const config = parse(MATT);

  it("asks what they need, then a size only for sized services they picked", () => {
    const questions = customQuizQuestions(config);
    expect(questions.map((q) => q.id)).toEqual(["services", "size_gutters"]);
    const answers = sanitizeQuizAnswers(config, {
      services: ["leaves", "gutters", "made-up"],
      size_gutters: "two",
      size_nothing: "x",
    });
    expect(answers).toEqual({ services: ["leaves", "gutters"], size_gutters: "two" });
    expect(isQuizComplete(config, answers)).toBe(true);
    expect(isQuizComplete(config, { services: ["gutters"] })).toBe(false);
  });

  it("adds up the owner's own prices, keeping price-by-text services at $0", () => {
    const estimate = estimateQuote(config, {
      services: ["salt", "leaves", "gutters", "trees"],
      size_gutters: "one",
    });
    expect(estimate.lines).toEqual([
      { key: "c_salt", range: [3500, 3500] },
      { key: "c_leaves", range: [15000, 50000] },
      { key: "c_gutters_one", range: [15000, 15000] },
      { key: "c_trees", range: [0, 0] },
    ]);
    expect(estimate.total).toEqual([33500, 68500]);
  });

  it("words every question and line from the owner's list", () => {
    const copy = customQuizCopy(config, tc);
    expect(copy("questions.services.title")).toBe("What do you need?");
    expect(copy("questions.services.options.leaves.label")).toBe("Full leaf cleanup");
    expect(copy("questions.services.options.leaves.sub")).toBe("$150 to $500");
    expect(copy("questions.services.options.restain.sub")).toBe("$300, plus material");
    expect(copy("questions.services.options.gutters.sub")).toBe("from $150");
    expect(copy("questions.services.options.trees.sub")).toBe("Price by text");
    expect(copy("questions.size_gutters.title")).toBe("Gutter cleaning: how big is the job?");
    expect(copy("questions.size_gutters.options.two.label")).toBe("Two story");
    expect(copy("questions.size_gutters.options.two.sub")).toBe("$200");
    expect(copy("lines.c_gutters_two")).toBe("Gutter cleaning, Two story");
    expect(copy("lines.c_salt")).toBe("Salt");
  });

  it("gives the owner and the customer readable text", () => {
    const answers = { services: ["leaves", "trees"] };
    const estimate = estimateQuote(config, answers);
    const copy = customQuizCopy(config, tc);
    expect(describeQuoteEstimate(estimate, (key) => copy(`lines.${key}`), { ownList: true })).toBe(
      "Instant quote: $150 to $500. Full leaf cleanup ($150 to $500); Tree trimming (price by text).",
    );
    expect(quoteServiceLabels(estimate, (key) => customShortLabel(config, key))).toEqual([
      "full leaf cleanup",
      "tree trimming",
    ]);

    const details = buildStorefrontLeadDetails({
      quiz: { trade: null, questions: customQuizQuestions(config), answers, estimate },
      t: copy,
      attribution: {} as never,
    });
    expect(details.service).toBe("full leaf cleanup + tree trimming");
    expect(details.answers).toEqual([
      { question: "What do you need?", answer: "Full leaf cleanup, Tree trimming" },
    ]);
    expect(details.estimate).toEqual({ lowCents: 15000, highCents: 50000 });
  });

  it("shows the owner's exact prices, not rounded to $5", () => {
    const odd = parse({
      kind: "custom",
      items: [{ id: "a", label: "Edging", range: [2200, 3350] }],
    });
    const copy = customQuizCopy(odd, tc);
    expect(copy("questions.services.options.a.sub")).toBe("$22 to $33.50");
    const estimate = estimateQuote(odd, { services: ["a"] });
    expect(describeQuoteEstimate(estimate, () => "Edging", { ownList: true })).toBe(
      "Instant quote: $22 to $33.50. Edging ($22 to $33.50).",
    );
  });

  it("never tells the owner the estimate was $0 when everything is price by text", () => {
    const answers = { services: ["trees"] };
    const details = buildStorefrontLeadDetails({
      quiz: {
        trade: null,
        questions: customQuizQuestions(config),
        answers,
        estimate: estimateQuote(config, answers),
      },
      t: customQuizCopy(config, tc),
      attribution: {} as never,
    });
    expect(details.estimate).toBeUndefined();
    expect(details.service).toBe("tree trimming");
  });

  it("says price by text when nothing picked has a price", () => {
    const estimate = estimateQuote(config, { services: ["trees"] });
    expect(estimate.total).toEqual([0, 0]);
    expect(describeQuoteEstimate(estimate, () => "Tree trimming", { ownList: true })).toBe(
      "Instant quote: price by text. Tree trimming (price by text).",
    );
  });
});

describe("an owner who prices unpriced services after a walkthrough", () => {
  const walk = parse({ ...MATT, unpricedPricing: "walkthrough" });

  it("stores the setting only when it is walkthrough, and old forms read as by text", () => {
    expect(walk.unpricedPricing).toBe("walkthrough");
    expect(unpricedPricingOf(walk)).toBe("walkthrough");
    const byText = parse(MATT);
    expect("unpricedPricing" in byText).toBe(false);
    expect(unpricedPricingOf(byText)).toBe("text");
    expect("unpricedPricing" in parse({ ...MATT, unpricedPricing: "text" })).toBe(false);
    expect("unpricedPricing" in parse({ ...MATT, unpricedPricing: "nonsense" })).toBe(false);
  });

  it("survives a save and reload", () => {
    expect(parse(JSON.parse(JSON.stringify(walk))).unpricedPricing).toBe("walkthrough");
  });

  it("says priced after a walkthrough on unpriced services, notes included", () => {
    const withNote = parse({
      kind: "custom",
      unpricedPricing: "walkthrough",
      items: [
        { id: "design", label: "Landscape design", note: "free estimate", range: [0, 0] },
        { id: "mow", label: "Mowing", range: [4500, 4500] },
      ],
    });
    const copy = customQuizCopy(withNote, tc);
    expect(copy("questions.services.options.design.sub")).toBe(
      "Priced after a walkthrough, free estimate",
    );
    expect(copy("questions.services.options.mow.sub")).toBe("$45");
    expect(customQuizCopy(walk, tc)("questions.services.options.trees.sub")).toBe(
      "Priced after a walkthrough",
    );
  });

  it("keeps price by text for everyone else", () => {
    expect(customQuizCopy(parse(MATT), tc)("questions.services.options.trees.sub")).toBe(
      "Price by text",
    );
  });

  it("marks the running tally as walkthrough", () => {
    expect(customStartingTally(walk, ["leaves", "trees"])).toEqual({
      cents: 15000,
      byText: 1,
      walkthrough: true,
    });
    expect(customStartingTally(parse(MATT), ["leaves", "trees"])).toEqual({
      cents: 15000,
      byText: 1,
    });
  });

  it("tells the quiz runner how unpriced services are priced", () => {
    expect(customQuizDefinition(walk, tc).unpricedPricing).toBe("walkthrough");
    expect(customQuizDefinition(parse(MATT), tc).unpricedPricing).toBe("text");
  });

  it("tells the owner a walkthrough is needed", () => {
    const mixed = estimateQuote(walk, { services: ["leaves", "trees"] });
    const copy = customQuizCopy(walk, tc);
    expect(
      describeQuoteEstimate(mixed, (key) => copy(`lines.${key}`), {
        ownList: true,
        walkthrough: true,
      }),
    ).toBe(
      "Instant quote: $150 to $500. Full leaf cleanup ($150 to $500); Tree trimming (walkthrough needed).",
    );
    const onlyWalk = estimateQuote(walk, { services: ["trees"] });
    expect(
      describeQuoteEstimate(onlyWalk, () => "Tree trimming", { ownList: true, walkthrough: true }),
    ).toBe("Instant quote: walkthrough needed. Tree trimming (walkthrough needed).");
  });
});
