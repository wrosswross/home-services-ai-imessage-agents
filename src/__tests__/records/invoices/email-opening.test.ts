import { describe, expect, it } from "vitest";

import {
  invoiceEmailOpening,
  invoiceEmailSubject,
  invoiceServiceLabel,
  receiptEmailOpening,
  receiptEmailSubject,
  receiptSentLine,
} from "@/records/lib/invoices/email-opening";

describe("invoiceServiceLabel", () => {
  it("prefers the plan title for a plan visit", () => {
    expect(
      invoiceServiceLabel({ planTitle: " Mowing every 2 weeks ", lineItems: [{ name: "Mowing" }] }),
    ).toBe("Mowing every 2 weeks");
  });

  it("uses the main line, skipping add-ons, sub-services, credits and children", () => {
    expect(
      invoiceServiceLabel({
        planTitle: null,
        lineItems: [
          { name: "Loyalty credit", type: "credit" },
          { name: "Gutter add-on", type: "addon" },
          { name: "Edging", type: "service", parentLineItemId: "p-1" },
          { name: "House wash", type: "service" },
        ],
      }),
    ).toBe("House wash");
  });

  it("drops a trailing period so the opening never ends in two", () => {
    expect(invoiceServiceLabel({ lineItems: [{ name: "Lawn mowing. " }] })).toBe("Lawn mowing");
    expect(invoiceServiceLabel({ planTitle: "Weekly mow.", lineItems: [] })).toBe("Weekly mow");
    expect(invoiceServiceLabel({ lineItems: [{ name: " . " }] })).toBeNull();
  });

  it("falls back to any non-credit line, then null", () => {
    expect(invoiceServiceLabel({ lineItems: [{ name: "Gutter add-on", type: "addon" }] })).toBe(
      "Gutter add-on",
    );
    expect(invoiceServiceLabel({ planTitle: "  ", lineItems: [] })).toBeNull();
    expect(invoiceServiceLabel({ lineItems: [{ name: "Credit", type: "credit" }] })).toBeNull();
  });
});

describe("invoiceServiceLabel with several services", () => {
  const svc = (name: string, extra: Record<string, unknown> = {}) => ({
    name,
    type: "service",
    ...extra,
  });

  it("names both of two services", () => {
    expect(invoiceServiceLabel({ lineItems: [svc("House wash"), svc("Roof wash")] })).toBe(
      "House wash and Roof wash",
    );
  });

  it("names the first and says and more for three or more", () => {
    expect(
      invoiceServiceLabel({
        lineItems: [svc("House wash"), svc("Roof wash"), svc("Driveway cleaning")],
      }),
    ).toBe("House wash and more");
  });

  it("counts only top-level services: credits, add-ons, sub-services and children don't add one", () => {
    expect(
      invoiceServiceLabel({
        lineItems: [
          svc("House wash"),
          { name: "Loyalty credit", type: "credit" },
          { name: "Gutter add-on", type: "addon" },
          { name: "Window track", type: "subservice" },
          svc("Edging", { parentLineItemId: "p-1" }),
          svc("Roof wash"),
        ],
      }),
    ).toBe("House wash and Roof wash");
  });

  it("counts the same service twice as one", () => {
    expect(invoiceServiceLabel({ lineItems: [svc("Lawn mowing"), svc("lawn mowing.")] })).toBe(
      "Lawn mowing",
    );
  });

  it("still prefers the plan title", () => {
    expect(
      invoiceServiceLabel({
        planTitle: "Spring package",
        lineItems: [svc("House wash"), svc("Roof wash"), svc("Gutters")],
      }),
    ).toBe("Spring package");
  });
});

describe("email openings", () => {
  it("reads exactly as decided", () => {
    expect(receiptEmailOpening({ formattedAmount: "$85.00", service: "Lawn mowing" })).toBe(
      "Thank you. We received your payment of $85.00 for Lawn mowing.",
    );
    expect(
      invoiceEmailOpening({ businessName: "Greenline Lawn Care", service: "Spring cleanup" }),
    ).toBe("Thank you for choosing Greenline Lawn Care. Here's your invoice for Spring cleanup.");
  });

  it("drops the service clause when there is none, and never says Village", () => {
    expect(receiptEmailOpening({ formattedAmount: "$85.00", service: null })).toBe(
      "Thank you. We received your payment of $85.00.",
    );
    expect(invoiceEmailOpening({ businessName: "  ", service: null })).toBe(
      "Thank you for choosing us. Here's your invoice.",
    );
  });
});

describe("paid invoice emails say receipt", () => {
  it("subject names the business and what was paid, with cents like the body", () => {
    expect(receiptEmailSubject({ businessName: "Greenline Lawn Care", paidCents: 17000 })).toBe(
      "Receipt from Greenline Lawn Care for $170.00",
    );
    expect(receiptEmailSubject({ businessName: " ", paidCents: 17000 })).toBe(
      "Receipt from your provider for $170.00",
    );
    expect(invoiceEmailSubject({ businessName: "Greenline Lawn Care", totalCents: 15000 })).toBe(
      "Invoice from Greenline Lawn Care for $150.00",
    );
    expect(receiptEmailSubject({ businessName: "Greenline Lawn Care", paidCents: 8550 })).toBe(
      "Receipt from Greenline Lawn Care for $85.50",
    );
  });

  it("second line shows the tip next to the total, and nothing extra without one", () => {
    expect(
      receiptSentLine({
        businessName: "Greenline Lawn Care",
        receiptNumber: "INV-0001",
        totalCents: 15000,
        tipCents: 2000,
      }),
    ).toBe("Greenline Lawn Care sent you receipt INV-0001 for $150.00 plus a $20.00 tip.");
    expect(
      receiptSentLine({
        businessName: "Greenline Lawn Care",
        receiptNumber: "INV-0001",
        totalCents: 15000,
        tipCents: 0,
      }),
    ).toBe("Greenline Lawn Care sent you receipt INV-0001 for $150.00.");
  });
});
