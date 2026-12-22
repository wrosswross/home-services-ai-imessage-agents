import { describe, it, expect } from "vitest";
import { computeServiceTotal, formatServicePrice } from "@/records/lib/validations/provider-service";

describe("Price calculation by pricing type", () => {
  describe("flat pricing", () => {
    it("returns exact base price", () => {
      expect(computeServiceTotal(5500, "flat", 1)).toBe(5500);
    });

    it("ignores quantity for flat pricing", () => {
      expect(computeServiceTotal(5500, "flat", 10)).toBe(5500);
    });
  });

  describe("hourly pricing", () => {
    it("calculates for 1 hour", () => {
      expect(computeServiceTotal(4500, "hourly", 1)).toBe(4500);
    });

    it("calculates for 2 hours", () => {
      expect(computeServiceTotal(4500, "hourly", 2)).toBe(9000);
    });

    it("calculates for 0.5 hours (30 min)", () => {
      expect(computeServiceTotal(4500, "hourly", 0.5)).toBe(2250);
    });

    it("rounds correctly for fractional results", () => {
      expect(computeServiceTotal(3333, "hourly", 1.5)).toBe(5000);
    });
  });

  describe("per_unit pricing", () => {
    it("calculates for 10 bales at $6.50", () => {
      expect(computeServiceTotal(650, "per_unit", 10)).toBe(6500);
    });

    it("calculates for 25 bales at $6.50", () => {
      expect(computeServiceTotal(650, "per_unit", 25)).toBe(16250);
    });

    it("handles 1 unit", () => {
      expect(computeServiceTotal(650, "per_unit", 1)).toBe(650);
    });
  });

  describe("starts_at pricing", () => {
    it("returns base price (floor) regardless of quantity", () => {
      expect(computeServiceTotal(15000, "starts_at", 1)).toBe(15000);
      expect(computeServiceTotal(15000, "starts_at", 5)).toBe(15000);
    });
  });
});

describe("Minimum quantity enforcement", () => {
  it("per_unit: 10 bale minimum at $6.50/bale = $65.00", () => {
    const minimumQuantity = 10;
    const basePriceCents = 650;
    const total = computeServiceTotal(basePriceCents, "per_unit", minimumQuantity);
    expect(total).toBe(6500);
  });

  it("hourly: 2 hour minimum at $45/hr = $90.00", () => {
    const minimumQuantity = 2;
    const basePriceCents = 4500;
    const total = computeServiceTotal(basePriceCents, "hourly", minimumQuantity);
    expect(total).toBe(9000);
  });
});

describe("Price display formatting", () => {
  it("displays all four pricing types correctly", () => {
    expect(formatServicePrice(5500, "flat")).toBe("$55.00");
    expect(formatServicePrice(4500, "hourly")).toBe("$45.00/hr");
    expect(formatServicePrice(650, "per_unit", "bale")).toBe("$6.50/bale");
    expect(formatServicePrice(15000, "starts_at")).toBe("From $150.00");
  });

  it("handles zero cents correctly", () => {
    expect(formatServicePrice(10000, "flat")).toBe("$100.00");
  });

  it("handles small amounts", () => {
    expect(formatServicePrice(100, "flat")).toBe("$1.00");
  });

  it("handles large amounts", () => {
    expect(formatServicePrice(10000000, "flat")).toBe("$100000.00");
  });
});
