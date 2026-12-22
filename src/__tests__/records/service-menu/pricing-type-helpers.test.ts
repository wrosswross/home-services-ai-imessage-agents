import { describe, it, expect } from "vitest";
import {
  PRICING_TYPE_OPTIONS,
  centsToInputValue,
  parsePriceToCents,
  pricingBreakdown,
  rateUnitOptions,
  rateUnitVisible,
  startingFromLabel,
} from "@/records/lib/services/pricing-type";

describe("PRICING_TYPE_OPTIONS", () => {
  it("matches the spec options + order exactly", () => {
    expect(PRICING_TYPE_OPTIONS.map((o) => o.value)).toEqual([
      "flat",
      "hourly",
      "per_unit",
      "starts_at",
    ]);
    expect(PRICING_TYPE_OPTIONS.map((o) => o.label)).toEqual([
      "Flat",
      "Hourly",
      "Per Unit",
      "Starts At",
    ]);
  });
});

describe("rateUnitVisible", () => {
  it("shows the rate-unit dropdown only for per_unit and hourly", () => {
    expect(rateUnitVisible("per_unit")).toBe(true);
    expect(rateUnitVisible("hourly")).toBe(true);
    expect(rateUnitVisible("flat")).toBe(false);
    expect(rateUnitVisible("starts_at")).toBe(false);
  });
});

describe("rateUnitOptions", () => {
  it("locks hourly to a single 'hour' unit", () => {
    expect(rateUnitOptions("hourly")).toEqual(["hour"]);
  });
  it("offers a unit list for per_unit", () => {
    expect(rateUnitOptions("per_unit")).toContain("sq ft");
    expect(rateUnitOptions("per_unit").length).toBeGreaterThan(1);
  });
  it("offers nothing for flat / starts_at", () => {
    expect(rateUnitOptions("flat")).toEqual([]);
    expect(rateUnitOptions("starts_at")).toEqual([]);
  });
});

describe("pricingBreakdown", () => {
  it("flat", () => {
    expect(pricingBreakdown(5500, "flat", null)).toEqual({
      pricingType: "Flat",
      rateUnit: "—",
      unitPrice: "$55.00",
    });
  });
  it("hourly", () => {
    expect(pricingBreakdown(3500, "hourly", null)).toEqual({
      pricingType: "Hourly",
      rateUnit: "Per hour",
      unitPrice: "$35.00/hour",
    });
  });
  it("per_unit uses unitLabel", () => {
    expect(pricingBreakdown(650, "per_unit", "bale")).toEqual({
      pricingType: "Per unit",
      rateUnit: "Per bale",
      unitPrice: "$6.50/bale",
    });
  });
  it("starts_at", () => {
    expect(pricingBreakdown(15000, "starts_at", null)).toEqual({
      pricingType: "Starts at",
      rateUnit: "—",
      unitPrice: "From $150.00",
    });
  });
});

describe("startingFromLabel", () => {
  it("drops trailing .00", () => {
    expect(startingFromLabel(6000)).toBe("Starting from $60");
  });
  it("keeps cents when present", () => {
    expect(startingFromLabel(6050)).toBe("Starting from $60.50");
  });
});

describe("parsePriceToCents / centsToInputValue (money = integer cents)", () => {
  it("parses currency strings to integer cents", () => {
    expect(parsePriceToCents("$60")).toBe(6000);
    expect(parsePriceToCents("60")).toBe(6000);
    expect(parsePriceToCents("60.50")).toBe(6050);
  });
  it("rejects empty / non-positive input", () => {
    expect(parsePriceToCents("")).toBeNull();
    expect(parsePriceToCents("abc")).toBeNull();
    expect(parsePriceToCents("0")).toBeNull();
    expect(parsePriceToCents("-5")).toBeNull();
  });
  it("round-trips cents back into an editable field value", () => {
    expect(centsToInputValue(6050)).toBe("$60.50");
    expect(centsToInputValue(6000)).toBe("$60.00");
  });
});
