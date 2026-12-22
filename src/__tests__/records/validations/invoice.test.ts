import { describe, it, expect } from "vitest";
import {
  createInvoiceSchema,
  updateInvoiceSchema,
  invoiceLineItemSchema,
  computeInvoiceTotals,
  toStoredLineItemType,
} from "@/records/lib/validations/invoice";

describe("invoiceLineItemSchema", () => {
  const validItem = {
    type: "service" as const,
    name: "Lawn Mowing",
    unitPriceCents: 5000,
    quantity: 1,
  };

  it("accepts a valid line item", () => {
    expect(invoiceLineItemSchema.safeParse(validItem).success).toBe(true);
  });

  it("accepts all valid types (incl. volume — Q1 mirror)", () => {
    for (const type of ["service", "package", "addon", "custom", "volume"]) {
      expect(invoiceLineItemSchema.safeParse({ ...validItem, type }).success).toBe(true);
    }
  });

  it("accepts a volume line item with a unit label", () => {
    const result = invoiceLineItemSchema.safeParse({
      type: "volume",
      name: "Pine straw",
      unitPriceCents: 1200,
      quantity: 8,
      unitLabel: "bale",
    });
    expect(result.success).toBe(true);
  });

  it("rejects unknown line item types", () => {
    expect(invoiceLineItemSchema.safeParse({ ...validItem, type: "bogus" }).success).toBe(false);
  });

  it("rejects empty name", () => {
    expect(invoiceLineItemSchema.safeParse({ ...validItem, name: "" }).success).toBe(false);
  });

  it("rejects negative price", () => {
    expect(invoiceLineItemSchema.safeParse({ ...validItem, unitPriceCents: -1 }).success).toBe(
      false,
    );
  });

  it("rejects zero quantity", () => {
    expect(invoiceLineItemSchema.safeParse({ ...validItem, quantity: 0 }).success).toBe(false);
  });

  it("accepts optional fields", () => {
    const result = invoiceLineItemSchema.safeParse({
      ...validItem,
      referenceId: "a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11",
      description: "Full service",
      unitLabel: "sqft",
      parentLineItemId: null,
    });
    expect(result.success).toBe(true);
  });
});

describe("toStoredLineItemType (volume → custom DB mapping)", () => {
  it("maps volume onto the custom DB enum member", () => {
    expect(toStoredLineItemType("volume")).toBe("custom");
  });

  it("passes through the native DB enum members unchanged", () => {
    for (const type of ["service", "package", "addon", "custom"] as const) {
      expect(toStoredLineItemType(type)).toBe(type);
    }
  });
});

describe("createInvoiceSchema", () => {
  const validInvoice = {
    customerName: "Jane Doe",
    lineItems: [{ type: "service" as const, name: "Mowing", unitPriceCents: 5000, quantity: 2 }],
  };

  it("accepts a valid invoice", () => {
    expect(createInvoiceSchema.safeParse(validInvoice).success).toBe(true);
  });

  it("rejects missing customer name", () => {
    expect(createInvoiceSchema.safeParse({ ...validInvoice, customerName: "" }).success).toBe(
      false,
    );
  });

  it("rejects empty line items", () => {
    expect(createInvoiceSchema.safeParse({ ...validInvoice, lineItems: [] }).success).toBe(false);
  });

  it("accepts optional fields including quoteId and bookingId", () => {
    const result = createInvoiceSchema.safeParse({
      ...validInvoice,
      customerEmail: "jane@example.com",
      customerAddress: "123 Main St",
      customerProfileId: "a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a11",
      notes: "Payment due on receipt",
      quoteId: "a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a12",
      bookingId: "a0eebc99-9c0b-4ef8-bb6d-6bb9bd380a13",
    });
    expect(result.success).toBe(true);
  });

  it("rejects invalid email", () => {
    expect(
      createInvoiceSchema.safeParse({ ...validInvoice, customerEmail: "not-email" }).success,
    ).toBe(false);
  });
});

describe("updateInvoiceSchema", () => {
  it("accepts partial updates", () => {
    expect(updateInvoiceSchema.safeParse({ customerName: "Updated" }).success).toBe(true);
  });

  it("accepts updating just notes", () => {
    expect(updateInvoiceSchema.safeParse({ notes: "New note" }).success).toBe(true);
  });

  it("accepts updating line items", () => {
    const result = updateInvoiceSchema.safeParse({
      lineItems: [{ type: "custom", name: "Custom work", unitPriceCents: 10000, quantity: 1 }],
    });
    expect(result.success).toBe(true);
  });
});

describe("computeInvoiceTotals", () => {
  it("charges no customer-visible service fee (embedded fee model)", () => {
    const items = [
      { unitPriceCents: 5000, quantity: 2 },
      { unitPriceCents: 2500, quantity: 1 },
    ];
    const result = computeInvoiceTotals(items);
    expect(result.subtotalCents).toBe(12500);
    expect(result.serviceFeeCents).toBe(0);
    expect(result.totalCents).toBe(12500);
  });

  it("handles single item", () => {
    const result = computeInvoiceTotals([{ unitPriceCents: 10000, quantity: 1 }]);
    expect(result.subtotalCents).toBe(10000);
    expect(result.serviceFeeCents).toBe(0);
    expect(result.totalCents).toBe(10000);
  });

  it("adds no surcharge for odd amounts", () => {
    const result = computeInvoiceTotals([{ unitPriceCents: 333, quantity: 1 }]);
    expect(result.serviceFeeCents).toBe(0);
    expect(result.totalCents).toBe(333);
  });

  it("handles zero-value items", () => {
    const result = computeInvoiceTotals([{ unitPriceCents: 0, quantity: 5 }]);
    expect(result.subtotalCents).toBe(0);
    expect(result.serviceFeeCents).toBe(0);
    expect(result.totalCents).toBe(0);
  });
});

// I5 regression guard (updated for the embedded-fee model): the customer's total
// must equal the line-item subtotal exactly; no service-fee surcharge is added
// on top. Village's platform cut is now taken from the provider's payout via the
// Stripe Connect application fee (see tier/features `bookingFeeBps`), not here.
describe("platform service fee (I5 guard)", () => {
  it("keeps the customer total equal to the subtotal (no surcharge)", () => {
    const { subtotalCents, serviceFeeCents, totalCents } = computeInvoiceTotals([
      { unitPriceCents: 10000, quantity: 1 },
    ]);
    expect(serviceFeeCents).toBe(0);
    expect(totalCents).toBe(subtotalCents);
  });

  it("still adds no surcharge when a volume line item is present", () => {
    // volume items are priced per-unit (unitPriceCents * quantity); the subtotal
    // reflects them, but no service fee is layered on top.
    const { subtotalCents, serviceFeeCents, totalCents } = computeInvoiceTotals([
      { unitPriceCents: 1200, quantity: 10 }, // a "volume" line: $120
    ]);
    expect(subtotalCents).toBe(12000);
    expect(serviceFeeCents).toBe(0);
    expect(totalCents).toBe(12000);
  });
});
