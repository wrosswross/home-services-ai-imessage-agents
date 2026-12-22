import { describe, it, expect } from "vitest";
import {
  effectiveQuantity,
  computeSubservicePrice,
  computeSubserviceDuration,
  computeSubserviceCost,
  computeSubserviceLine,
  computeJobTotals,
  deriveCostFromMargin,
  marginPercentFromCost,
  aggregateQuoteDuration,
  type ServiceEconomicsInput,
} from "@/records/lib/services/service-economics";

describe("effectiveQuantity", () => {
  it("defaults minimum to 1", () => {
    expect(effectiveQuantity(0)).toBe(1);
    expect(effectiveQuantity(3)).toBe(3);
  });

  it("enforces explicit minimum", () => {
    expect(effectiveQuantity(5, 10)).toBe(10);
    expect(effectiveQuantity(12, 10)).toBe(12);
  });
});

describe("computeSubservicePrice", () => {
  describe("flat", () => {
    const sub: ServiceEconomicsInput = {
      pricingType: "flat",
      basePriceCents: 5500,
    };

    it("returns base price regardless of quantity", () => {
      expect(computeSubservicePrice(sub, 1)).toBe(5500);
      expect(computeSubservicePrice(sub, 10)).toBe(5500);
    });
  });

  describe("hourly", () => {
    const sub: ServiceEconomicsInput = {
      pricingType: "hourly",
      basePriceCents: 4500,
      minimumQuantity: 2,
    };

    it("multiplies rate by hours", () => {
      expect(computeSubservicePrice(sub, 3)).toBe(13500);
    });

    it("enforces minimum hours", () => {
      expect(computeSubservicePrice(sub, 1)).toBe(9000);
    });
  });

  describe("per_unit", () => {
    const sub: ServiceEconomicsInput = {
      pricingType: "per_unit",
      basePriceCents: 650,
      unitLabel: "bale",
      minimumQuantity: 10,
    };

    it("multiplies rate by units", () => {
      expect(computeSubservicePrice(sub, 25)).toBe(16250);
    });

    it("enforces minimum units", () => {
      expect(computeSubservicePrice(sub, 5)).toBe(6500);
    });
  });
});

describe("computeSubserviceDuration", () => {
  describe("flat", () => {
    it("uses estimatedDurationMin when set", () => {
      const sub: ServiceEconomicsInput = {
        pricingType: "flat",
        basePriceCents: 5000,
        estimatedDurationMin: 45,
      };
      expect(computeSubserviceDuration(sub, 1)).toBe(45);
    });

    it("defaults to 0 when unset", () => {
      const sub: ServiceEconomicsInput = {
        pricingType: "flat",
        basePriceCents: 5000,
      };
      expect(computeSubserviceDuration(sub, 1)).toBe(0);
    });
  });

  describe("hourly", () => {
    it("converts hours to minutes when estimatedDurationMin is unset", () => {
      const sub: ServiceEconomicsInput = {
        pricingType: "hourly",
        basePriceCents: 4500,
      };
      expect(computeSubserviceDuration(sub, 2)).toBe(120);
    });

    it("uses explicit estimatedDurationMin override", () => {
      const sub: ServiceEconomicsInput = {
        pricingType: "hourly",
        basePriceCents: 4500,
        estimatedDurationMin: 90,
      };
      expect(computeSubserviceDuration(sub, 2)).toBe(90);
    });
  });

  describe("per_unit", () => {
    it("scales durationPerUnitMin by quantity", () => {
      const sub: ServiceEconomicsInput = {
        pricingType: "per_unit",
        basePriceCents: 650,
        unitLabel: "bale",
        durationPerUnitMin: 8,
      };
      expect(computeSubserviceDuration(sub, 12)).toBe(96);
    });

    it("adds base estimatedDurationMin to per-unit scaling", () => {
      const sub: ServiceEconomicsInput = {
        pricingType: "per_unit",
        basePriceCents: 650,
        unitLabel: "bale",
        estimatedDurationMin: 15,
        durationPerUnitMin: 8,
      };
      expect(computeSubserviceDuration(sub, 12)).toBe(111);
    });

    it("enforces minimum quantity for duration scaling", () => {
      const sub: ServiceEconomicsInput = {
        pricingType: "per_unit",
        basePriceCents: 650,
        unitLabel: "bale",
        durationPerUnitMin: 8,
        minimumQuantity: 10,
      };
      expect(computeSubserviceDuration(sub, 5)).toBe(80);
    });
  });
});

describe("computeSubserviceCost", () => {
  it("returns null when defaultCostCents is unset", () => {
    const sub: ServiceEconomicsInput = {
      pricingType: "flat",
      basePriceCents: 5000,
    };
    expect(computeSubserviceCost(sub, 1)).toBeNull();
  });

  it("multiplies defaultCostCents by effective quantity", () => {
    const sub: ServiceEconomicsInput = {
      pricingType: "per_unit",
      basePriceCents: 650,
      defaultCostCents: 400,
      minimumQuantity: 10,
    };
    expect(computeSubserviceCost(sub, 12)).toBe(4800);
    expect(computeSubserviceCost(sub, 5)).toBe(4000);
  });
});

describe("computeSubserviceLine", () => {
  it("returns a complete line snapshot", () => {
    const sub: ServiceEconomicsInput = {
      pricingType: "per_unit",
      basePriceCents: 650,
      unitLabel: "bale",
      durationPerUnitMin: 8,
      defaultCostCents: 400,
    };

    expect(computeSubserviceLine(sub, 12)).toEqual({
      priceCents: 7800,
      durationMin: 96,
      costCents: 4800,
      quantity: 12,
      unitLabel: "bale",
    });
  });
});

describe("computeJobTotals", () => {
  const parent: ServiceEconomicsInput = {
    pricingType: "flat",
    basePriceCents: 5500,
    estimatedDurationMin: 60,
    defaultCostCents: 3000,
  };

  it("aggregates parent and subservice economics", () => {
    const totals = computeJobTotals(parent, 1, [
      {
        subservice: {
          pricingType: "per_unit",
          basePriceCents: 650,
          unitLabel: "bale",
          durationPerUnitMin: 8,
          defaultCostCents: 400,
        },
        quantity: 12,
      },
      {
        subservice: {
          pricingType: "flat",
          basePriceCents: 1500,
          estimatedDurationMin: 20,
          defaultCostCents: 800,
        },
        quantity: 1,
      },
    ]);

    expect(totals).toEqual({
      priceCents: 14800,
      durationMin: 176,
      costCents: 8600,
    });
  });

  it("returns null cost when any line lacks cost", () => {
    const totals = computeJobTotals(parent, 1, [
      {
        subservice: {
          pricingType: "flat",
          basePriceCents: 1500,
        },
        quantity: 1,
      },
    ]);

    expect(totals.priceCents).toBe(7000);
    expect(totals.durationMin).toBe(60);
    expect(totals.costCents).toBeNull();
  });
});

describe("deriveCostFromMargin", () => {
  it("returns null for empty or invalid margin", () => {
    expect(deriveCostFromMargin(10000, "percent", "")).toBeNull();
    expect(deriveCostFromMargin(10000, "percent", "abc")).toBeNull();
    expect(deriveCostFromMargin(10000, "percent", "-5")).toBeNull();
  });

  it("derives cost from percent margin", () => {
    expect(deriveCostFromMargin(10000, "percent", "25")).toBe(7500);
    expect(deriveCostFromMargin(10000, "percent", "100")).toBe(0);
    expect(deriveCostFromMargin(10000, "percent", "150")).toBe(0);
  });

  it("derives cost from dollar margin", () => {
    expect(deriveCostFromMargin(10000, "dollar", "25")).toBe(7500);
    expect(deriveCostFromMargin(10000, "dollar", "150")).toBe(0);
  });

  it("treats cost mode as a direct cost entry (not a margin)", () => {
    expect(deriveCostFromMargin(10000, "cost", "25")).toBe(2500);
    expect(deriveCostFromMargin(10000, "cost", "0")).toBe(0);
  });

  it("does not clamp cost mode against price (allows negative margin)", () => {
    expect(deriveCostFromMargin(10000, "cost", "150")).toBe(15000);
  });
});

describe("marginPercentFromCost", () => {
  it("computes the live margin percent from price and cost", () => {
    expect(marginPercentFromCost(10000, 2500)).toBe(75);
    expect(marginPercentFromCost(10000, 0)).toBe(100);
  });

  it("returns null when cost or price is not computable", () => {
    expect(marginPercentFromCost(10000, null)).toBeNull();
    expect(marginPercentFromCost(0, 500)).toBeNull();
  });

  it("can go negative when cost exceeds price", () => {
    expect(marginPercentFromCost(10000, 15000)).toBe(-50);
  });
});

describe("aggregateQuoteDuration", () => {
  it("sums parent and subservice durations", () => {
    expect(aggregateQuoteDuration(60, [96, 20, 15])).toBe(191);
  });

  it("returns parent duration when no subservices", () => {
    expect(aggregateQuoteDuration(45, [])).toBe(45);
  });
});
