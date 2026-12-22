import { describe, expect, it } from "vitest";

import { parseCustomQuizConfig } from "@/records/lib/quote-quiz/custom";
import { quoteItemsFromServices, quoteLineFromService } from "@/records/lib/quote-quiz/from-services";

// Baskfield Lawn Care's booking page, the done-for-you page that shipped
// without a quote form (Nov 2026).
const baskfield = [
  { name: "Firewood: half cord", pricingType: "flat", basePriceCents: 17500 },
  { name: "Firewood: full cord", pricingType: "flat", basePriceCents: 30000 },
  { name: "Mulching", pricingType: "per_unit", basePriceCents: 9500, unitLabel: "yard" },
  { name: "Mowing: up to 1/2 acre", pricingType: "flat", basePriceCents: 5000 },
  { name: "Mowing: 1/2 to 1 acre", pricingType: "flat", basePriceCents: 7500 },
  { name: "Mowing: over 1 acre", pricingType: "starts_at", basePriceCents: 10000 },
  { name: "General lawn maintenance", pricingType: "starts_at", basePriceCents: 0 },
] as const;

describe("quoteLineFromService", () => {
  it("keeps a set price, and makes rates and quote-only services price by text", () => {
    expect(
      quoteLineFromService({ name: "Salt", pricingType: "flat", basePriceCents: 3500 }),
    ).toEqual({ label: "Salt", range: [3500, 3500], note: null });
    expect(
      quoteLineFromService({ name: "Handyman", pricingType: "hourly", basePriceCents: 6000 }),
    ).toEqual({ label: "Handyman", range: [0, 0], note: "$60 per hour" });
    expect(
      quoteLineFromService({ name: "Trees", pricingType: "starts_at", basePriceCents: 0 }),
    ).toEqual({ label: "Trees", range: [0, 0], note: null });
  });
});

describe("quoteItemsFromServices", () => {
  it("folds 'Name: size' services into one line with sizes", () => {
    const items = quoteItemsFromServices(baskfield);
    expect(items.map((i) => i.label)).toEqual([
      "Firewood",
      "Mulching",
      "Mowing",
      "General lawn maintenance",
    ]);
    expect(items[0]).toMatchObject({
      range: [17500, 30000],
      note: null,
      sizes: [
        { label: "Half cord", range: [17500, 17500] },
        { label: "Full cord", range: [30000, 30000] },
      ],
    });
    expect(items[1]).toMatchObject({ range: [0, 0], note: "$95 per yard", sizes: [] });
    expect(items[2]).toMatchObject({
      range: [5000, 10000],
      note: "Over 1 acre is $100 and up",
      sizes: [
        { label: "Up to 1/2 acre", range: [5000, 5000] },
        { label: "1/2 to 1 acre", range: [7500, 7500] },
        { label: "Over 1 acre", range: [10000, 10000] },
      ],
    });
    expect(items[3]).toMatchObject({ range: [0, 0], note: null, sizes: [] });
  });

  it("leaves a lone 'Name: detail' service as its own line", () => {
    const items = quoteItemsFromServices([
      { name: "Pressure washing: driveway", pricingType: "flat", basePriceCents: 15000 },
      { name: "Gutters", pricingType: "starts_at", basePriceCents: 12000 },
    ]);
    expect(items).toEqual([
      { label: "Pressure washing: driveway", range: [15000, 15000], note: null, sizes: [] },
      { label: "Gutters", range: [12000, 12000], note: "and up", sizes: [] },
    ]);
  });

  it("produces a list the quote form accepts", () => {
    const config = parseCustomQuizConfig({
      kind: "custom",
      items: quoteItemsFromServices(baskfield),
      checkServiceArea: false,
    });
    expect(config?.items).toHaveLength(4);
    expect(config?.items[2]?.sizes).toHaveLength(3);
  });

  it("returns nothing usable for a page with no services", () => {
    expect(quoteItemsFromServices([])).toEqual([]);
    expect(
      parseCustomQuizConfig({ kind: "custom", items: [], checkServiceArea: false }),
    ).toBeNull();
  });
});
