import { describe, expect, it } from "vitest";

import { defaultDocumentSmsCaption } from "@/lib/inbox/document-sms-body";
import {
  autopayOffEmailLine,
  deferredDocumentSmsBody,
  receiptAmountLine,
  withAutopayOffLink,
} from "@/lib/inbox/send-document";

// Counsel's autopay terms promise a turn-off link in every payment text: the
// receipt for an automatic charge carries the link Village sends.
describe("receipt turn-off link", () => {
  it("appends the link when Village sends one, and only then", () => {
    const caption = "Receipt VLG-1 for Dana - $40.00, paid in full.";
    expect(withAutopayOffLink(caption, "https://village.example.com/autopay-off/a.b")).toBe(
      `${caption} To turn off automatic payments: https://village.example.com/autopay-off/a.b`,
    );
    expect(withAutopayOffLink(caption, undefined)).toBe(caption);
  });

  it("meets the conversation bar", () => {
    const text = withAutopayOffLink("Receipt", "https://x.test/autopay-off/a.b");
    expect(text).not.toMatch(/[–—]/);
    expect(text).not.toMatch(/\b(reply|text)\s+[A-Z]{2,}\b/);
  });

  it("the receipt email carries the same line", () => {
    expect(autopayOffEmailLine("https://village.example.com/autopay-off/a.b")).toBe(
      "To turn off automatic payments: https://village.example.com/autopay-off/a.b",
    );
  });
});

// One text per visit: the receipt for an automatic charge is the
// only text, so it says which card was charged and keeps the turn-off link.
// No customer name, no "Thank you for your business!", no " - ".
describe("automatic charge receipt text", () => {
  const receipt = (chargedCardLast4?: string | null, service: string | null = "House wash") =>
    defaultDocumentSmsCaption({
      kind: "invoice",
      customerName: "Dana Smith",
      formattedTotal: "$170.00",
      invoiceNumber: "VLG-1",
      isReceipt: true,
      service,
      businessName: "Greenline Lawn Care",
      ...(chargedCardLast4 !== undefined ? { chargedCardLast4 } : {}),
    });

  it("names the business and the card ending, and keeps the turn-off link", () => {
    expect(withAutopayOffLink(receipt("4242"), "https://village.example.com/autopay-off/a.b")).toBe(
      "Greenline Lawn Care charged $170.00 to your card ending in 4242 for House wash. Thank you. " +
        "To turn off automatic payments: https://village.example.com/autopay-off/a.b",
    );
  });

  it("says card on file when Village did not send the last 4, and drops a missing service", () => {
    expect(receipt(null, null)).toBe(
      "Greenline Lawn Care charged $170.00 to your card on file. Thank you.",
    );
  });

  it("opens every other receipt like its email, from the business", () => {
    expect(receipt()).toBe(
      "Thank you from Greenline Lawn Care. We received your payment of $170.00 for House wash.",
    );
    expect(receipt(undefined, null)).toBe(
      "Thank you from Greenline Lawn Care. We received your payment of $170.00.",
    );
  });

  it("Avery's Nov 29 samples", () => {
    const sample = (chargedCardLast4?: string) =>
      defaultDocumentSmsCaption({
        kind: "invoice",
        customerName: "Dana Smith",
        formattedTotal: "$150.00",
        isReceipt: true,
        service: "House wash",
        businessName: "Greenline Lawn Care",
        ...(chargedCardLast4 ? { chargedCardLast4 } : {}),
      });
    expect(sample()).toBe(
      "Thank you from Greenline Lawn Care. We received your payment of $150.00 for House wash.",
    );
    expect(withAutopayOffLink(sample("4242"), "https://village.example.com/autopay-off/a.b")).toBe(
      "Greenline Lawn Care charged $150.00 to your card ending in 4242 for House wash. Thank you. " +
        "To turn off automatic payments: https://village.example.com/autopay-off/a.b",
    );
  });

  it("never names the customer or keeps the old sign-off", () => {
    for (const text of [receipt("4242"), receipt(null), receipt()]) {
      expect(text).not.toContain("Dana");
      expect(text).not.toContain("Thank you for your business");
      expect(text).not.toContain(" - ");
    }
  });
});

describe("invoice text", () => {
  const invoice = (service: string | null, businessName?: string) =>
    defaultDocumentSmsCaption({
      kind: "invoice",
      customerName: "Dana Smith",
      formattedTotal: "$150.00",
      invoiceNumber: "VLG-1",
      service,
      ...(businessName !== undefined ? { businessName } : {}),
    });

  it("opens like the invoice email and ends in a colon for the link", () => {
    expect(invoice("House wash", "Greenline Lawn Care")).toBe(
      "Thank you for choosing Greenline Lawn Care. Here's your invoice for House wash:",
    );
    expect(invoice("House wash and Roof wash", "Greenline Lawn Care")).toBe(
      "Thank you for choosing Greenline Lawn Care. Here's your invoice for House wash and Roof wash:",
    );
    expect(invoice(null)).toBe("Thank you for choosing us. Here's your invoice:");
  });
});

describe("text held for quiet hours", () => {
  const url = "https://village.example.com/invoices/tok";
  it("carries the link, after the invoice colon or on its own line", () => {
    expect(deferredDocumentSmsBody("Here's your invoice for House wash:", url)).toBe(
      `Here's your invoice for House wash: ${url}`,
    );
    expect(deferredDocumentSmsBody("Thank you. We received your payment of $170.00.", url)).toBe(
      `Thank you. We received your payment of $170.00.\n${url}`,
    );
  });

  it("puts an autopay receipt's page link before the turn-off line", () => {
    const off = "https://village.example.com/autopay-off/a.b";
    const caption = withAutopayOffLink(
      "Greenline Lawn Care charged $170.00 to your card ending in 4242 for House wash. Thank you.",
      off,
    );
    const body = deferredDocumentSmsBody(caption, url);
    expect(body).toBe(
      "Greenline Lawn Care charged $170.00 to your card ending in 4242 for House wash. Thank you.\n" +
        `${url}\nTo turn off automatic payments: ${off}`,
    );
    expect(body.split(url)).toHaveLength(2);
    expect(body.split(off)).toHaveLength(2);
  });

  it("leaves a text that already has the link, or has none to add", () => {
    expect(deferredDocumentSmsBody(`See ${url}`, url)).toBe(`See ${url}`);
    expect(deferredDocumentSmsBody("Receipt", null)).toBe("Receipt");
  });
});

describe("receipt email amount line", () => {
  it("shows the tip when there is one", () => {
    expect(receiptAmountLine(15000, 2000)).toBe("$150.00 plus a $20.00 tip");
  });
  it("is unchanged without a tip", () => {
    expect(receiptAmountLine(15000, 0)).toBe("$150.00 total");
    expect(receiptAmountLine(15000, null)).toBe("$150.00 total");
  });
});
