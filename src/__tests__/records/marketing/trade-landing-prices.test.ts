import { describe, expect, it } from "vitest";

import {
  AD_PRICES,
  JH_PRICES,
  LS_PRICES,
  PW_PRICES,
  TRADE_LANDINGS,
  TRADE_LANDING_SLUGS,
} from "@/records/lib/marketing/trade-landing";

// The demo quote prices on /for/[trade]. They also seed each provider's
// instant quote form and the trade booking-page templates, so a change here is
// a pricing decision: update this table on purpose, never to make a test pass.
// November 2026: every price raised about 20%.
const $ = (low: number, high: number) => [low * 100, high * 100];

describe("trade landing demo prices", () => {
  it("pressure washing (WASH)", () => {
    expect(PW_PRICES).toEqual({
      house1: $(300, 400),
      house2: $(425, 550),
      house3: $(575, 725),
      drive1: $(120, 175),
      drive2: $(175, 250),
      drive3: $(275, 350),
      patio: $(120, 200),
      deck: $(200, 325),
      roof: $(475, 775),
    });
  });

  it("auto detailing (DETAIL)", () => {
    expect(AD_PRICES).toEqual({
      ext_car: $(95, 130),
      int_car: $(145, 200),
      full_car: $(225, 300),
      cond_normal: $(0, 25),
      cond_rough: $(50, 90),
    });
  });

  it("junk hauling (JUNK)", () => {
    expect(JH_PRICES).toEqual({
      load_few: $(115, 175),
      load_bed: $(200, 300),
      load_half: $(350, 475),
      load_full: $(600, 775),
      heavy_mattress: $(35, 55),
      heavy_appliance: $(50, 70),
      heavy_hottub: $(175, 300),
      heavy_debris: $(90, 175),
      carry_garage: $(0, 30),
      carry_inside: $(30, 60),
      carry_stairs: $(60, 120),
    });
  });

  it("landscaping (MOW)", () => {
    expect(LS_PRICES).toEqual({
      mow_small: $(55, 70),
      mow_medium: $(70, 95),
      mow_large: $(100, 140),
      freq_biweekly: $(10, 20),
      freq_once: $(25, 40),
      straw_small: $(225, 300),
      straw_medium: $(275, 350),
      straw_large: $(475, 650),
      mulch_small: $(300, 350),
      mulch_medium: $(550, 725),
      mulch_large: $(1075, 1450),
      shrubs_few: $(90, 145),
      shrubs_some: $(145, 250),
      shrubs_lots: $(250, 400),
      leaves_small: $(200, 325),
      leaves_medium: $(300, 550),
      leaves_large: $(475, 950),
      cleanup: $(175, 350),
      aerate_small: $(120, 200),
      aerate_medium: $(175, 300),
      aerate_large: $(275, 425),
      overseed_small: $(175, 300),
      overseed_medium: $(300, 475),
      overseed_large: $(475, 775),
    });
  });

  it.each(TRADE_LANDING_SLUGS)("%s prices read as round numbers, low before high", (slug) => {
    for (const [key, [low, high]] of Object.entries(TRADE_LANDINGS[slug].defaultPrices)) {
      for (const cents of [low, high]) {
        // $5 steps under $150, $25 steps from there up.
        const step = cents < 15000 ? 500 : 2500;
        expect(cents % step, `${slug}/${key}: ${cents}`).toBe(0);
      }
      expect(low, `${slug}/${key}`).toBeLessThan(high);
    }
  });

  it.each(TRADE_LANDING_SLUGS)("%s price rows show the same numbers as its table", (slug) => {
    const { priceRows, defaultPrices } = TRADE_LANDINGS[slug];
    const tableValues = new Set(Object.values(defaultPrices).map(([l, h]) => `${l}-${h}`));
    for (const row of priceRows) {
      if (row.low === null) continue;
      expect(tableValues.has(`${row.low}-${row.high}`), row.key).toBe(true);
    }
  });
});
