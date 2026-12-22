import { describe, expect, it } from "vitest";

import {
  estimateJunkHauling,
  estimateLandscaping,
  estimatePressureWashing,
} from "@/records/lib/marketing/trade-landing";
import { isServiceLineKey, quoteServiceLabels } from "@/records/lib/quote-quiz/service-labels";

describe("quoteServiceLabels", () => {
  it("names pressure washing surfaces the way the text-back lists them", () => {
    const estimate = estimatePressureWashing({
      surfaces: ["house", "driveway", "deck"],
      stories: "2",
      drive: "2",
    });
    expect(quoteServiceLabels(estimate)).toEqual(["house siding", "driveway", "deck or fence"]);
  });

  it("drops modifier lines and repeats", () => {
    const estimate = estimateLandscaping({
      services: ["mow", "aerate"],
      lot: "medium",
      freq: "once",
      grass: "fescue",
    });
    // freq_once is a modifier; overseeding rides along with fescue aeration.
    expect(quoteServiceLabels(estimate)).toEqual(["lawn mowing", "aeration", "overseeding"]);
  });

  it("leaves out carry distance and unknown keys", () => {
    const estimate = estimateJunkHauling({ load: "bed", heavy: ["mattress"], spot: "stairs" });
    expect(quoteServiceLabels(estimate)).toEqual(["junk removal", "mattress"]);
    expect(quoteServiceLabels({ lines: [{ key: "mystery", range: [0, 0] }] })).toEqual([]);
  });
});

describe("isServiceLineKey", () => {
  it("is true for services and false for modifiers", () => {
    expect(isServiceLineKey("house2")).toBe(true);
    expect(isServiceLineKey("mow_small")).toBe(true);
    expect(isServiceLineKey("bundle")).toBe(false);
    expect(isServiceLineKey("freq_biweekly")).toBe(false);
    expect(isServiceLineKey("carry_stairs")).toBe(false);
  });
});
