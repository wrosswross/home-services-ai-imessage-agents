import { describe, it, expect } from "vitest";

import {
  formatDocumentMoney,
  buildDocumentEmailSubject,
  sanitizeFilenamePart,
  buildDocumentPdfFilename,
  buildDocumentPublicUrl,
  buildDocumentPdfUrl,
  buildInvoicePaymentUrl,
} from "@/lib/documents/document-delivery";

describe("formatDocumentMoney", () => {
  it("omits trailing .00 for whole dollars", () => {
    expect(formatDocumentMoney(5000)).toBe("$50");
  });

  it("keeps cents when present", () => {
    expect(formatDocumentMoney(5050)).toBe("$50.50");
  });
});

describe("buildDocumentEmailSubject", () => {
  it("builds invoice subject", () => {
    expect(
      buildDocumentEmailSubject({
        kind: "invoice",
        businessName: "Atlanta Shine",
        customerName: "Karen Williams",
        totalCents: 5000,
      }),
    ).toBe("Invoice from Atlanta Shine for $50.00");
  });

  // Customer-facing: no customer name, cents like the body.
  it("builds a receipt subject for what was paid, tip included", () => {
    const receipt = (tipCents: number | null) =>
      buildDocumentEmailSubject({
        kind: "invoice",
        businessName: "Greenline Lawn Care",
        customerName: "Karen Williams",
        totalCents: 15000,
        isPaid: true,
        tipCents,
      });
    expect(receipt(2000)).toBe("Receipt from Greenline Lawn Care for $170.00");
    expect(receipt(null)).toBe("Receipt from Greenline Lawn Care for $150.00");
    expect(receipt(2000)).not.toContain("Karen");
  });

  it("reads naturally without a business name", () => {
    expect(
      buildDocumentEmailSubject({
        kind: "invoice",
        businessName: " ",
        customerName: "Karen Williams",
        totalCents: 8550,
        isPaid: true,
      }),
    ).toBe("Receipt from your provider for $85.50");
  });

  it("builds quote subject", () => {
    expect(
      buildDocumentEmailSubject({
        kind: "quote",
        businessName: "Atlanta Shine",
        customerName: "Karen Williams",
        totalCents: 12500,
      }),
    ).toBe("Quote from Atlanta Shine for $125.00");
  });

  it("names no customer in the quote subject and always shows cents", () => {
    const subject = buildDocumentEmailSubject({
      kind: "quote",
      businessName: "Greenline Lawn Care",
      customerName: "Karen Williams",
      totalCents: 15000,
    });
    expect(subject).toBe("Quote from Greenline Lawn Care for $150.00");
    expect(subject).not.toContain("Karen");
    expect(
      buildDocumentEmailSubject({
        kind: "quote",
        businessName: "Your provider",
        customerName: "Karen Williams",
        totalCents: 12550,
      }),
    ).toBe("Quote from your provider for $125.50");
  });
});

describe("buildDocumentPdfFilename", () => {
  it("uses YYYY.MM.DD_Business_Customer.pdf with underscores", () => {
    const name = buildDocumentPdfFilename({
      businessName: "Atlanta Shine Co.",
      customerName: "Karen Williams",
      date: new Date("2026-07-16T15:00:00.000Z"),
    });
    expect(name).toBe("2026.07.16_Atlanta_Shine_Co._Karen_Williams.pdf");
  });

  it("strips unsafe characters", () => {
    expect(sanitizeFilenamePart("Karen / Williams??")).toBe("Karen_Williams");
  });
});

describe("document URLs", () => {
  it("builds village public and comms PDF URLs", () => {
    expect(buildDocumentPublicUrl("invoice", "tok-1")).toMatch(
      /\/invoices\/tok-1$/,
    );
    expect(buildDocumentPdfUrl("quote", "tok-2")).toMatch(
      /\/api\/documents\/quote\/tok-2$/,
    );
    expect(buildDocumentPdfUrl("invoice", "tok-1", "2026.09.04_CollegeBoys_Customer.pdf")).toMatch(
      /\/api\/documents\/invoice\/tok-1\/2026\.09\.04_CollegeBoys_Customer\.pdf$/,
    );
    expect(buildInvoicePaymentUrl("tok-1")).toMatch(/\/invoices\/tok-1$/);
  });
});
