import { describe, it, expect } from "vitest";
import {
  createQuoteSchema,
  updateQuoteSchema,
  quoteLineItemSchema,
  computeQuoteTotals,
  generateToken,
  todayLocalISODate,
} from "@/records/lib/validations/quote";

// Local `YYYY-MM-DD` for `offsetDays` from today (negative = past).
function isoDateOffset(offsetDays: number): string {
  const d = new Date();
  d.setDate(d.getDate() + offsetDays);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

describe("quoteLineItemSchema", () => {
  const validItem = {
    type: "service" as const,
    name: "Lawn Mowing",
    unitPriceCents: 5000,
    quantity: 1,
  };

  it("accepts a valid line item", () => {
    expect(quoteLineItemSchema.safeParse(validItem).success).toBe(true);
  });

  it("accepts all valid types", () => {
    for (const type of ["service", "package", "addon", "custom", "volume", "subservice"]) {
      expect(quoteLineItemSchema.safeParse({ ...validItem, type }).success).toBe(true);
    }
    expect(
      quoteLineItemSchema.safeParse({
        ...validItem,
        type: "credit",
        unitPriceCents: -2000,
        name: "Referral credit",
      }).success,
    ).toBe(true);
  });

  it("rejects an unknown type", () => {
    const result = quoteLineItemSchema.safeParse({ ...validItem, type: "bogus" });
    expect(result.success).toBe(false);
  });

  // Q1 regression: the builder emits `type: "volume"` for per-unit items. This
  // proves such an item validates and survives a parse → output → re-parse trip
  // (the round-trip the quote API performs before persisting).
  it("accepts and round-trips a volume line item", () => {
    const volumeItem = {
      type: "volume" as const,
      name: "Pine straw",
      unitLabel: "bale",
      unitPriceCents: 1200,
      quantity: 8,
    };
    const first = quoteLineItemSchema.safeParse(volumeItem);
    expect(first.success).toBe(true);
    if (!first.success) return;

    expect(first.data.type).toBe("volume");
    expect(first.data.unitLabel).toBe("bale");

    const second = quoteLineItemSchema.safeParse(first.data);
    expect(second.success).toBe(true);
    if (second.success) {
      expect(second.data).toEqual(first.data);
    }
  });

  it("accepts a volume item inside a full createQuoteSchema payload", () => {
    const result = createQuoteSchema.safeParse({
      customerName: "Jane Doe",
      lineItems: [
        {
          type: "volume" as const,
          name: "Mulch",
          unitLabel: "cu yd",
          unitPriceCents: 4500,
          quantity: 3,
        },
      ],
    });
    expect(result.success).toBe(true);
  });

  it("rejects empty name", () => {
    const result = quoteLineItemSchema.safeParse({ ...validItem, name: "" });
    expect(result.success).toBe(false);
  });

  it("rejects negative price for non-credit items", () => {
    const result = quoteLineItemSchema.safeParse({ ...validItem, unitPriceCents: -1 });
    expect(result.success).toBe(false);
  });

  it("accepts a negative credit line item", () => {
    const result = quoteLineItemSchema.safeParse({
      type: "credit" as const,
      name: "Referral credit",
      unitPriceCents: -2000,
      quantity: 1,
    });
    expect(result.success).toBe(true);
  });

  it("rejects a non-negative credit line item", () => {
    const result = quoteLineItemSchema.safeParse({
      type: "credit" as const,
      name: "Referral credit",
      unitPriceCents: 2000,
      quantity: 1,
    });
    expect(result.success).toBe(false);
  });

  // Bug 2: a labeled custom line item with a $0 price (e.g. "Haul away
  // debris: included") is a legitimate free line item and must be accepted
  // by the API, not just tolerated client-side.
  it("accepts a zero-price custom line item", () => {
    const result = quoteLineItemSchema.safeParse({
      type: "custom" as const,
      name: "Haul away debris — included",
      unitPriceCents: 0,
      quantity: 1,
    });
    expect(result.success).toBe(true);
  });

  it("accepts a zero-price custom line item inside a full createQuoteSchema payload", () => {
    const result = createQuoteSchema.safeParse({
      customerName: "Jane Doe",
      lineItems: [
        {
          type: "custom" as const,
          name: "Haul away debris — included",
          unitPriceCents: 0,
          quantity: 1,
        },
      ],
    });
    expect(result.success).toBe(true);
  });

  it("rejects zero quantity", () => {
    const result = quoteLineItemSchema.safeParse({ ...validItem, quantity: 0 });
    expect(result.success).toBe(false);
  });

  it("accepts optional fields", () => {
    const result = quoteLineItemSchema.safeParse({
      ...validItem,
      referenceId: "a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11",
      description: "Front and back yard",
      unitLabel: "per sqft",
      parentLineItemId: null,
    });
    expect(result.success).toBe(true);
  });
});

describe("createQuoteSchema", () => {
  const validQuote = {
    customerName: "Jane Doe",
    lineItems: [{ type: "service" as const, name: "Mowing", unitPriceCents: 5000, quantity: 2 }],
  };

  it("accepts a valid quote", () => {
    expect(createQuoteSchema.safeParse(validQuote).success).toBe(true);
  });

  it("rejects missing customer name", () => {
    const result = createQuoteSchema.safeParse({ ...validQuote, customerName: "" });
    expect(result.success).toBe(false);
  });

  it("rejects empty line items", () => {
    const result = createQuoteSchema.safeParse({ ...validQuote, lineItems: [] });
    expect(result.success).toBe(false);
  });

  it("accepts all optional fields", () => {
    const result = createQuoteSchema.safeParse({
      ...validQuote,
      customerEmail: "jane@example.com",
      customerAddress: "123 Main St",
      customerProfileId: "a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11",
      notes: "Please schedule for Monday",
      validUntil: isoDateOffset(30),
    });
    expect(result.success).toBe(true);
  });

  it("rejects invalid email", () => {
    const result = createQuoteSchema.safeParse({
      ...validQuote,
      customerEmail: "not-an-email",
    });
    expect(result.success).toBe(false);
  });

  it("rejects a validUntil date in the past", () => {
    const result = createQuoteSchema.safeParse({
      ...validQuote,
      validUntil: isoDateOffset(-1),
    });
    expect(result.success).toBe(false);
  });

  it("accepts today as validUntil", () => {
    const result = createQuoteSchema.safeParse({
      ...validQuote,
      validUntil: todayLocalISODate(),
    });
    expect(result.success).toBe(true);
  });

  it("accepts a null / omitted validUntil", () => {
    expect(createQuoteSchema.safeParse({ ...validQuote, validUntil: null }).success).toBe(true);
  });

  it("rejects a quote whose credits exceed charges", () => {
    const result = createQuoteSchema.safeParse({
      customerName: "Jane Doe",
      lineItems: [
        { type: "service" as const, name: "Mowing", unitPriceCents: 5000, quantity: 1 },
        { type: "credit" as const, name: "Referral credit", unitPriceCents: -6000, quantity: 1 },
      ],
    });
    expect(result.success).toBe(false);
  });

  it("accepts a quote with a referral credit that keeps total non-negative", () => {
    const result = createQuoteSchema.safeParse({
      customerName: "Jane Doe",
      lineItems: [
        { type: "service" as const, name: "Mowing", unitPriceCents: 5000, quantity: 1 },
        { type: "credit" as const, name: "Referral credit", unitPriceCents: -2000, quantity: 1 },
      ],
    });
    expect(result.success).toBe(true);
  });
});

describe("updateQuoteSchema", () => {
  it("accepts partial updates", () => {
    expect(updateQuoteSchema.safeParse({ customerName: "Updated" }).success).toBe(true);
  });

  it("accepts updating just notes", () => {
    expect(updateQuoteSchema.safeParse({ notes: "New note" }).success).toBe(true);
  });

  it("accepts updating line items", () => {
    const result = updateQuoteSchema.safeParse({
      lineItems: [
        { type: "custom" as const, name: "Custom work", unitPriceCents: 10000, quantity: 1 },
      ],
    });
    expect(result.success).toBe(true);
  });

  it("rejects name that is too short", () => {
    const result = updateQuoteSchema.safeParse({ customerName: "" });
    expect(result.success).toBe(false);
  });
});

describe("createQuoteSchema subservice integrity", () => {
  const parentId = "a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11";
  const subLineId = "b1eebc99-9c0b-4ef8-bb6d-6bb9bd380a22";
  const subRefId = "c2eebc99-9c0b-4ef8-bb6d-6bb9bd380a33";

  it("accepts a service with nested subservice lines", () => {
    const result = createQuoteSchema.safeParse({
      customerName: "Jane Doe",
      lineItems: [
        {
          id: parentId,
          type: "service" as const,
          referenceId: "d3eebc99-9c0b-4ef8-bb6d-6bb9bd380a44",
          name: "Lawn care",
          unitPriceCents: 5500,
          quantity: 1,
        },
        {
          id: subLineId,
          type: "subservice" as const,
          referenceId: subRefId,
          name: "Edging",
          unitPriceCents: 1500,
          quantity: 1,
          parentLineItemId: parentId,
        },
      ],
    });
    expect(result.success).toBe(true);
  });

  it("rejects orphan subservice rows", () => {
    const result = createQuoteSchema.safeParse({
      customerName: "Jane Doe",
      lineItems: [
        {
          id: subLineId,
          type: "subservice" as const,
          referenceId: subRefId,
          name: "Edging",
          unitPriceCents: 1500,
          quantity: 1,
        },
      ],
    });
    expect(result.success).toBe(false);
  });
});

describe("computeQuoteTotals", () => {
  it("charges no customer-visible service fee (embedded fee model)", () => {
    const items = [
      { unitPriceCents: 5000, quantity: 2 },
      { unitPriceCents: 2500, quantity: 1 },
    ];
    const result = computeQuoteTotals(items);
    expect(result.subtotalCents).toBe(12500);
    expect(result.serviceFeeCents).toBe(0);
    expect(result.totalCents).toBe(12500);
  });

  it("handles a single item", () => {
    const result = computeQuoteTotals([{ unitPriceCents: 10000, quantity: 1 }]);
    expect(result.subtotalCents).toBe(10000);
    expect(result.serviceFeeCents).toBe(0);
    expect(result.totalCents).toBe(10000);
  });

  it("adds no surcharge for odd amounts", () => {
    const result = computeQuoteTotals([{ unitPriceCents: 333, quantity: 1 }]);
    expect(result.subtotalCents).toBe(333);
    expect(result.serviceFeeCents).toBe(0);
    expect(result.totalCents).toBe(333);
  });

  it("handles zero-value items", () => {
    const result = computeQuoteTotals([{ unitPriceCents: 0, quantity: 5 }]);
    expect(result.subtotalCents).toBe(0);
    expect(result.serviceFeeCents).toBe(0);
    expect(result.totalCents).toBe(0);
  });

  it("handles large quantities", () => {
    const result = computeQuoteTotals([{ unitPriceCents: 100, quantity: 1000 }]);
    expect(result.subtotalCents).toBe(100000);
    expect(result.serviceFeeCents).toBe(0);
    expect(result.totalCents).toBe(100000);
  });

  it("sums parent service and subservice line totals", () => {
    const result = computeQuoteTotals([
      { unitPriceCents: 5500, quantity: 1 },
      { unitPriceCents: 650, quantity: 12 },
      { unitPriceCents: 1500, quantity: 1 },
    ]);
    expect(result.subtotalCents).toBe(14800);
    expect(result.totalCents).toBe(14800);
  });
});

describe("generateToken", () => {
  it("generates a 32-character string", () => {
    const token = generateToken();
    expect(token).toHaveLength(32);
  });

  it("generates URL-safe characters only", () => {
    const token = generateToken();
    expect(token).toMatch(/^[A-Za-z0-9]+$/);
  });

  it("generates unique tokens", () => {
    const tokens = new Set(Array.from({ length: 100 }, () => generateToken()));
    expect(tokens.size).toBe(100);
  });
});
