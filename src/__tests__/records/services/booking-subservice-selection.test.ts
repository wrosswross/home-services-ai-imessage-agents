import { describe, expect, it } from "vitest";
import {
  resolveBookingEconomics,
  subserviceSelectionsFromQuoteLineItems,
} from "@/records/lib/services/booking-subservice-selection";

const parentService = {
  pricingType: "flat" as const,
  basePriceCents: 5000,
  estimatedDurationMin: 60,
};

const subservices = [
  {
    id: "sub-1",
    name: "Edge",
    pricingType: "flat" as const,
    basePriceCents: 1500,
    unitLabel: null,
    minimumQuantity: null,
    estimatedDurationMin: 15,
    durationPerUnitMin: null,
    defaultCostCents: null,
  },
  {
    id: "sub-2",
    name: "Mulch",
    pricingType: "per_unit" as const,
    basePriceCents: 650,
    unitLabel: "bale",
    minimumQuantity: 10,
    estimatedDurationMin: 0,
    durationPerUnitMin: 8,
    defaultCostCents: null,
  },
];

describe("resolveBookingEconomics", () => {
  it("computes totals from parent + subservices when overrides omitted", () => {
    const result = resolveBookingEconomics(
      parentService,
      [{ subserviceId: "sub-1", quantity: 1 }],
      subservices,
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.result.priceCents).toBe(6500);
    expect(result.result.durationMin).toBe(75);
    expect(result.result.rows).toEqual([{ subserviceId: "sub-1", quantity: 1 }]);
  });

  it("rejects subservices that do not belong to the service", () => {
    const result = resolveBookingEconomics(
      parentService,
      [{ subserviceId: "00000000-0000-4000-8000-000000000099", quantity: 1 }],
      subservices,
    );
    expect(result.ok).toBe(false);
  });

  it("honours explicit duration/price overrides", () => {
    const result = resolveBookingEconomics(
      parentService,
      [{ subserviceId: "sub-2", quantity: 12 }],
      subservices,
      { durationMin: 120, priceCents: 9999 },
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.result.durationMin).toBe(120);
    expect(result.result.priceCents).toBe(9999);
  });
});

describe("subserviceSelectionsFromQuoteLineItems", () => {
  it("maps subservice quote lines to selections", () => {
    expect(
      subserviceSelectionsFromQuoteLineItems([
        { type: "service", referenceId: "svc-1", quantity: 1 },
        { type: "subservice", referenceId: "sub-1", quantity: 2 },
      ]),
    ).toEqual([{ subserviceId: "sub-1", quantity: 2 }]);
  });
});
