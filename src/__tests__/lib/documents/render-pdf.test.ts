import { describe, expect, it } from "vitest";

import {
  approvedQuote,
  barebonesInvoice,
  expiredQuote,
  fullInvoice,
  paidInvoice,
} from "@/__tests__/lib/documents/pdf-fixtures";
import {
  renderInvoicePdfFromData,
  renderQuotePdfFromData,
} from "@/lib/documents/render-pdf";

const NOW = new Date("2026-07-23T15:00:00.000Z");
const INVOICE_URL = "https://village.example.com/invoices/tok_inv_test";
const QUOTE_URL = "https://village.example.com/quotes/tok_qte_test";

async function extractText(buffer: Buffer): Promise<string> {
  // pdf-parse v2 is ESM/class-based (no default export).
  const { PDFParse } = await import("pdf-parse");
  const parser = new PDFParse({ data: new Uint8Array(buffer) });
  try {
    const result = await parser.getText();
    return result.text;
  } finally {
    await parser.destroy().catch(() => undefined);
  }
}

describe("renderInvoicePdfFromData / renderQuotePdfFromData", () => {
  it("renders a barebones invoice (Letter, embedded fonts, no orphaned labels)", async () => {
    const buffer = await renderInvoicePdfFromData(
      barebonesInvoice(),
      INVOICE_URL,
      NOW,
    );
    expect(buffer.byteLength).toBeGreaterThan(0);

    const latin1 = buffer.toString("latin1");
    expect(latin1).toMatch(/MediaBox\s*\[\s*0\s+0\s+612\s+792\s*\]/);
    expect(latin1).toContain("/FontFile2");

    const text = await extractText(buffer);
    expect(text).toContain("Amount due");
    expect(text).toContain("Tax");
    expect(text).toContain("Total");
    expect(text).toContain("Powered by Village");
    expect(text).not.toContain("Due date");
    expect(text).not.toContain("Notes");
    expect(text).not.toContain("Unit price");
  }, 60_000);

  it("renders a full invoice with due date, line items, CTA, and quote linkage", async () => {
    const buffer = await renderInvoicePdfFromData(fullInvoice(), INVOICE_URL, NOW);
    const text = await extractText(buffer);
    expect(text).toContain("Due date");
    expect(text).toContain("Unit price");
    expect(text).toContain("Pay this invoice");
    expect(text).toContain(INVOICE_URL);
    expect(text).toMatch(/Per accepted quote/i);
  }, 60_000);

  it("renders a paid invoice without pay CTA", async () => {
    const buffer = await renderInvoicePdfFromData(paidInvoice(), INVOICE_URL, NOW);
    const text = await extractText(buffer);
    expect(text).toContain("Paid");
    expect(text).not.toContain("Pay this invoice");
  }, 60_000);

  it("renders an expired quote without approve CTA or signature block", async () => {
    const buffer = await renderQuotePdfFromData(expiredQuote(), QUOTE_URL, NOW);
    const text = await extractText(buffer);
    expect(text).toContain("Expired");
    expect(text).toMatch(/expired on/i);
    expect(text).not.toContain("Review and approve");
    expect(text).not.toContain("Accepted by");
  }, 60_000);

  it("renders a pending quote CTA without the obsolete signature block", async () => {
    const data = {
      ...expiredQuote(),
      status: "sent",
      validUntil: "2026-09-01T12:00:00.000Z",
    };
    const buffer = await renderQuotePdfFromData(data, QUOTE_URL, NOW);
    const text = await extractText(buffer);
    expect(text).toContain("Review and approve");
    expect(text).not.toContain("Accepted by");
    expect(text).not.toContain("Printed name");
  }, 60_000);

  it("renders an approved quote with acceptance record and no signature/CTA", async () => {
    const buffer = await renderQuotePdfFromData(approvedQuote(), QUOTE_URL, NOW);
    const text = await extractText(buffer);
    expect(text).toContain("Approved by");
    expect(text).not.toContain("Printed name");
    expect(text).not.toContain("Review and approve");
  }, 60_000);
});
