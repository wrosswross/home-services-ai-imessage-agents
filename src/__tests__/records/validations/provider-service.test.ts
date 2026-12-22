import { describe, it, expect } from "vitest";
import {
  activationServiceSetupSchema,
  createProviderServiceSchema,
  updateProviderServiceSchema,
  createAddOnSchema,
  updateAddOnSchema,
  createServicePackageSchema,
  updateServicePackageSchema,
  formatServicePrice,
  computeServiceTotal,
  isServiceEconomicsComplete,
  subservicePersistFields,
  PRICE_MIN_CENTS,
  PRICE_MAX_CENTS,
  DURATION_MAX_MINUTES,
} from "@/records/lib/validations/provider-service";

describe("activationServiceSetupSchema", () => {
  const id = "550e8400-e29b-41d4-a716-446655440000";

  it("accepts quote-only setup without a price", () => {
    expect(
      activationServiceSetupSchema.safeParse({
        services: [{ id, requestMode: "quote", subservices: [] }],
      }).success,
    ).toBe(true);
  });

  it("requires a real integer-cent price for upfront setup", () => {
    expect(
      activationServiceSetupSchema.safeParse({
        services: [{ id, requestMode: "upfront", pricingType: "flat", basePriceCents: 0 }],
      }).success,
    ).toBe(false);
    expect(
      activationServiceSetupSchema.safeParse({
        services: [{ id, requestMode: "upfront", pricingType: "flat", basePriceCents: 6500 }],
      }).success,
    ).toBe(true);
  });

  it("requires a custom unit label for per-unit upfront payment", () => {
    const result = activationServiceSetupSchema.safeParse({
      services: [{ id, requestMode: "upfront", pricingType: "per_unit", basePriceCents: 50_00 }],
    });
    expect(result.success).toBe(false);
  });

  it("restricts request modes to their supported pricing types", () => {
    expect(
      activationServiceSetupSchema.safeParse({
        services: [{ id, requestMode: "upfront", pricingType: "hourly", basePriceCents: 6500 }],
      }).success,
    ).toBe(false);
    expect(
      activationServiceSetupSchema.safeParse({
        services: [
          { id, requestMode: "confirm_later", pricingType: "starts_at", basePriceCents: 6500 },
        ],
      }).success,
    ).toBe(true);
  });

  it("accepts uploaded and existing stock service photos", () => {
    for (const examplePhotoUrl of [
      "https://storage.example.com/portfolio/user-1/work.jpg?token=signed",
      "/service-library/lawn-care/a.jpg",
    ]) {
      expect(
        activationServiceSetupSchema.safeParse({
          services: [{ id, requestMode: "quote", examplePhotoUrl }],
        }).success,
      ).toBe(true);
    }
  });

  it("rejects unsafe or untrusted service photo URLs", () => {
    for (const examplePhotoUrl of [
      "javascript:alert(1)",
      "data:image/svg+xml,<svg/>",
      "/service-library/../private/photo.jpg",
      "/untrusted/photo.jpg",
    ]) {
      expect(
        activationServiceSetupSchema.safeParse({
          services: [{ id, requestMode: "quote", examplePhotoUrl }],
        }).success,
      ).toBe(false);
    }
  });
});

describe("createProviderServiceSchema", () => {
  it("accepts valid flat service", () => {
    const result = createProviderServiceSchema.safeParse({
      name: "Mow + Edge + Blow",
      pricingType: "flat",
      basePriceCents: 5500,
    });
    expect(result.success).toBe(true);
  });

  it("accepts valid hourly service", () => {
    const result = createProviderServiceSchema.safeParse({
      name: "General Cleanup",
      pricingType: "hourly",
      basePriceCents: 4500,
      minimumQuantity: 2,
    });
    expect(result.success).toBe(true);
  });

  it("accepts valid per_unit service with unitLabel", () => {
    const result = createProviderServiceSchema.safeParse({
      name: "Pine Straw",
      pricingType: "per_unit",
      basePriceCents: 650,
      unitLabel: "bale",
      minimumQuantity: 10,
    });
    expect(result.success).toBe(true);
  });

  it("rejects per_unit without unitLabel", () => {
    const result = createProviderServiceSchema.safeParse({
      name: "Pine Straw",
      pricingType: "per_unit",
      basePriceCents: 650,
    });
    expect(result.success).toBe(false);
  });

  it("accepts starts_at service", () => {
    const result = createProviderServiceSchema.safeParse({
      name: "Full Yard Cleanup",
      pricingType: "starts_at",
      basePriceCents: 15000,
    });
    expect(result.success).toBe(true);
  });

  it("rejects empty name", () => {
    const result = createProviderServiceSchema.safeParse({
      name: "",
      pricingType: "flat",
      basePriceCents: 5500,
    });
    expect(result.success).toBe(false);
  });

  it("rejects name over 100 chars", () => {
    const result = createProviderServiceSchema.safeParse({
      name: "A".repeat(101),
      pricingType: "flat",
      basePriceCents: 5500,
    });
    expect(result.success).toBe(false);
  });

  it("rejects price below minimum ($1.00 = 100 cents)", () => {
    const result = createProviderServiceSchema.safeParse({
      name: "Cheap Service",
      pricingType: "flat",
      basePriceCents: 99,
    });
    expect(result.success).toBe(false);
  });

  it("rejects price above maximum ($100k)", () => {
    const result = createProviderServiceSchema.safeParse({
      name: "Expensive Service",
      pricingType: "flat",
      basePriceCents: PRICE_MAX_CENTS + 1,
    });
    expect(result.success).toBe(false);
  });

  it("accepts boundary minimum price (100 cents = $1.00)", () => {
    const result = createProviderServiceSchema.safeParse({
      name: "Min Price Service",
      pricingType: "flat",
      basePriceCents: PRICE_MIN_CENTS,
    });
    expect(result.success).toBe(true);
  });

  it("accepts boundary maximum price", () => {
    const result = createProviderServiceSchema.safeParse({
      name: "Max Price Service",
      pricingType: "flat",
      basePriceCents: PRICE_MAX_CENTS,
    });
    expect(result.success).toBe(true);
  });

  it("rejects invalid pricingType", () => {
    const result = createProviderServiceSchema.safeParse({
      name: "Bad Type",
      pricingType: "weekly",
      basePriceCents: 5000,
    });
    expect(result.success).toBe(false);
  });
});

describe("updateProviderServiceSchema", () => {
  it("accepts partial update with only name", () => {
    const result = updateProviderServiceSchema.safeParse({ name: "New Name" });
    expect(result.success).toBe(true);
  });

  it("accepts empty update", () => {
    const result = updateProviderServiceSchema.safeParse({});
    expect(result.success).toBe(true);
  });
});

describe("createAddOnSchema", () => {
  it("accepts valid add-on", () => {
    const result = createAddOnSchema.safeParse({
      name: "Hedge Trimming",
      priceCents: 2500,
    });
    expect(result.success).toBe(true);
  });

  it("accepts add-on with serviceIds", () => {
    const result = createAddOnSchema.safeParse({
      name: "Leaf Blowing",
      priceCents: 1500,
      serviceIds: ["550e8400-e29b-41d4-a716-446655440000"],
    });
    expect(result.success).toBe(true);
  });

  it("rejects empty name", () => {
    const result = createAddOnSchema.safeParse({
      name: "",
      priceCents: 2500,
    });
    expect(result.success).toBe(false);
  });

  it("rejects price below minimum", () => {
    const result = createAddOnSchema.safeParse({
      name: "Too Cheap",
      priceCents: 50,
    });
    expect(result.success).toBe(false);
  });
});

describe("updateAddOnSchema", () => {
  it("accepts partial update", () => {
    const result = updateAddOnSchema.safeParse({ priceCents: 3000 });
    expect(result.success).toBe(true);
  });
});

describe("createServicePackageSchema", () => {
  it("accepts valid package", () => {
    const result = createServicePackageSchema.safeParse({
      name: "Premium Lawn Package",
      description: "Mow, edge, blow, hedge trim, and weed treatment",
      priceCents: 12500,
    });
    expect(result.success).toBe(true);
  });

  it("accepts package with isPopular", () => {
    const result = createServicePackageSchema.safeParse({
      name: "Basic Lawn",
      description: "Mow and edge",
      priceCents: 5500,
      isPopular: true,
    });
    expect(result.success).toBe(true);
  });

  it("rejects missing description", () => {
    const result = createServicePackageSchema.safeParse({
      name: "No Desc",
      priceCents: 5500,
    });
    expect(result.success).toBe(false);
  });

  it("rejects description over 500 chars", () => {
    const result = createServicePackageSchema.safeParse({
      name: "Long Desc",
      description: "A".repeat(501),
      priceCents: 5500,
    });
    expect(result.success).toBe(false);
  });
});

describe("updateServicePackageSchema", () => {
  it("accepts partial update", () => {
    const result = updateServicePackageSchema.safeParse({ isPopular: true });
    expect(result.success).toBe(true);
  });
});

describe("formatServicePrice", () => {
  it("formats flat price", () => {
    expect(formatServicePrice(5500, "flat")).toBe("$55.00");
  });

  it("formats hourly rate", () => {
    expect(formatServicePrice(4500, "hourly")).toBe("$45.00/hr");
  });

  it("formats per_unit with label", () => {
    expect(formatServicePrice(650, "per_unit", "bale")).toBe("$6.50/bale");
  });

  it("formats per_unit without label defaults to 'unit'", () => {
    expect(formatServicePrice(650, "per_unit")).toBe("$6.50/unit");
  });

  it("formats starts_at", () => {
    expect(formatServicePrice(15000, "starts_at")).toBe("From $150.00");
  });
});

describe("computeServiceTotal", () => {
  it("flat returns basePriceCents regardless of quantity", () => {
    expect(computeServiceTotal(5500, "flat", 1)).toBe(5500);
    expect(computeServiceTotal(5500, "flat", 5)).toBe(5500);
  });

  it("hourly multiplies by hours", () => {
    expect(computeServiceTotal(4500, "hourly", 2)).toBe(9000);
    expect(computeServiceTotal(4500, "hourly", 1.5)).toBe(6750);
  });

  it("per_unit multiplies by quantity", () => {
    expect(computeServiceTotal(650, "per_unit", 10)).toBe(6500);
    expect(computeServiceTotal(650, "per_unit", 25)).toBe(16250);
  });

  it("starts_at returns basePriceCents", () => {
    expect(computeServiceTotal(15000, "starts_at", 1)).toBe(15000);
  });
});

describe("duplicate subservice names", () => {
  const validBase = {
    name: "Lawn",
    pricingType: "flat" as const,
    basePriceCents: 5500,
  };

  it("rejects duplicate subservice names (case-insensitive, whitespace-insensitive) on create", () => {
    const result = createProviderServiceSchema.safeParse({
      ...validBase,
      subservices: [{ name: "Mow" }, { name: " mow " }],
    });
    expect(result.success).toBe(false);
    if (!result.success) {
      const messages = result.error.issues.map((i) => i.message);
      expect(messages.some((m) => /duplicate/i.test(m))).toBe(true);
      expect(
        result.error.issues.some(
          (i) =>
            i.path[0] === "subservices" && typeof i.path[1] === "number" && i.path[2] === "name",
        ),
      ).toBe(true);
    }
  });

  it("accepts unique subservice names on create", () => {
    const result = createProviderServiceSchema.safeParse({
      ...validBase,
      subservices: [{ name: "Mow" }, { name: "Edge" }, { name: "Blow" }],
    });
    expect(result.success).toBe(true);
  });

  it("rejects duplicate subservice names on update", () => {
    const result = updateProviderServiceSchema.safeParse({
      subservices: [{ name: "Trim hedges" }, { name: "TRIM HEDGES" }],
    });
    expect(result.success).toBe(false);
  });

  it("accepts an empty subservices array", () => {
    const result = createProviderServiceSchema.safeParse({
      ...validBase,
      subservices: [],
    });
    expect(result.success).toBe(true);
  });
});

describe("subservice economics fields", () => {
  const validBase = {
    name: "Lawn",
    pricingType: "flat" as const,
    basePriceCents: 5500,
  };

  it("accepts subservices with full economics fields", () => {
    const result = createProviderServiceSchema.safeParse({
      ...validBase,
      subservices: [
        {
          name: "Mulch",
          pricingType: "per_unit",
          basePriceCents: 650,
          unitLabel: "bag",
          minimumQuantity: 5,
          estimatedDurationMin: 15,
          durationPerUnitMin: 8,
          defaultCostCents: 400,
        },
      ],
    });
    expect(result.success).toBe(true);
  });

  it("accepts subservice pricingType starts_at (parity with parent services)", () => {
    const result = createProviderServiceSchema.safeParse({
      ...validBase,
      subservices: [{ name: "Cleanup", pricingType: "starts_at", basePriceCents: 5000 }],
    });
    expect(result.success).toBe(true);
  });

  it("rejects subservice per_unit without unitLabel", () => {
    const result = createProviderServiceSchema.safeParse({
      ...validBase,
      subservices: [{ name: "Mulch", pricingType: "per_unit", basePriceCents: 650 }],
    });
    expect(result.success).toBe(false);
  });

  it("rejects subservice basePriceCents between 1 and 99 cents", () => {
    const result = createProviderServiceSchema.safeParse({
      ...validBase,
      subservices: [{ name: "Cheap", basePriceCents: 50 }],
    });
    expect(result.success).toBe(false);
  });

  it("accepts subservice with zero basePriceCents (incomplete economics)", () => {
    const result = createProviderServiceSchema.safeParse({
      ...validBase,
      subservices: [{ name: "Placeholder" }],
    });
    expect(result.success).toBe(true);
  });
});

describe("parent durationPerUnitMin and estimatedDurationMin", () => {
  it("accepts durationPerUnitMin up to 720", () => {
    const result = createProviderServiceSchema.safeParse({
      name: "Pine Straw",
      pricingType: "per_unit",
      basePriceCents: 650,
      unitLabel: "bale",
      estimatedDurationMin: 720,
      durationPerUnitMin: 720,
    });
    expect(result.success).toBe(true);
  });

  it("rejects estimatedDurationMin above 720", () => {
    const result = createProviderServiceSchema.safeParse({
      name: "Long Job",
      pricingType: "flat",
      basePriceCents: 5500,
      estimatedDurationMin: DURATION_MAX_MINUTES + 1,
    });
    expect(result.success).toBe(false);
  });
});

describe("subservicePersistFields", () => {
  it("defaults pricingType to flat and basePriceCents to 0", () => {
    expect(subservicePersistFields({ name: "Edge" }, 2)).toEqual({
      name: "Edge",
      sortOrder: 2,
      pricingType: "flat",
      basePriceCents: 0,
      defaultCostCents: null,
      unitLabel: null,
      minimumQuantity: null,
      estimatedDurationMin: null,
      durationPerUnitMin: null,
    });
  });
});

describe("isServiceEconomicsComplete", () => {
  it("returns false when price is below minimum", () => {
    expect(isServiceEconomicsComplete({ pricingType: "flat", basePriceCents: 50 })).toBe(false);
  });

  it("returns false for flat without estimatedDurationMin", () => {
    expect(isServiceEconomicsComplete({ pricingType: "flat", basePriceCents: 5500 })).toBe(false);
  });

  it("returns true for flat with price and duration", () => {
    expect(
      isServiceEconomicsComplete({
        pricingType: "flat",
        basePriceCents: 5500,
        estimatedDurationMin: 60,
      }),
    ).toBe(true);
  });

  it("returns false for per_unit without unitLabel or duration hints", () => {
    expect(
      isServiceEconomicsComplete({
        pricingType: "per_unit",
        basePriceCents: 650,
        unitLabel: "bale",
      }),
    ).toBe(false);
  });

  it("returns true for hourly with valid price", () => {
    expect(isServiceEconomicsComplete({ pricingType: "hourly", basePriceCents: 4500 })).toBe(true);
  });
});
