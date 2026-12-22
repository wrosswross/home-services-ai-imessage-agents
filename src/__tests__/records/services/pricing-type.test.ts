import { describe, expect, it } from "vitest";
import { priceRowParts } from "@/records/lib/services/pricing-type";

describe("priceRowParts", () => {
  it("shows a plain flat rate with no prefix or suffix when there are no extras", () => {
    expect(priceRowParts(15000, "flat", null, false)).toEqual({
      prefix: "",
      amount: "$150",
      suffix: "",
    });
  });

  it("prefixes 'From ' and suffixes '/ hour' for hourly pricing with add-ons", () => {
    expect(priceRowParts(4500, "hourly", null, true)).toEqual({
      prefix: "From ",
      amount: "$45",
      suffix: " / hour",
    });
  });

  it("suffixes the unit label for per_unit pricing", () => {
    expect(priceRowParts(300, "per_unit", "sq ft", false)).toEqual({
      prefix: "",
      amount: "$3",
      suffix: " / sq ft",
    });
  });

  it("falls back to 'unit' when per_unit pricing has no unit label", () => {
    expect(priceRowParts(300, "per_unit", null, false).suffix).toBe(" / unit");
  });

  it("always prefixes 'From ' for starts_at pricing even with no extras", () => {
    expect(priceRowParts(5000, "starts_at", null, false).prefix).toBe("From ");
  });

  it("keeps cents in the amount when the price isn't a whole dollar", () => {
    expect(priceRowParts(4599, "flat", null, false).amount).toBe("$45.99");
  });
});
