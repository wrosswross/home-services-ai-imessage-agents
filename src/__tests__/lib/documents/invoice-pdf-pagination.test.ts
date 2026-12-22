import { describe, expect, it } from "vitest";

import { typicalInvoice } from "@/__tests__/lib/documents/pdf-fixtures";
import { renderInvoicePdfFromData } from "@/lib/documents/render-pdf";

const NOW = new Date("2026-07-23T15:00:00.000Z");
const INVOICE_URL = "https://village.example.com/invoices/tok_inv_pagination";

function countPdfPages(buffer: Buffer): number {
  const matches = buffer.toString("latin1").match(/\/Type\s*\/Page(?!s)/g);
  return matches?.length ?? 0;
}

async function extractText(buffer: Buffer): Promise<string> {
  const { PDFParse } = await import("pdf-parse");
  const parser = new PDFParse({ data: new Uint8Array(buffer) });
  try {
    const result = await parser.getText();
    return result.text;
  } finally {
    await parser.destroy().catch(() => undefined);
  }
}

describe("invoice PDF pagination", () => {
  it("fits a representative 8-line invoice on one Letter page", async () => {
    const buffer = await renderInvoicePdfFromData(
      typicalInvoice(8),
      INVOICE_URL,
      NOW,
    );
    expect(countPdfPages(buffer)).toBe(1);

    const text = await extractText(buffer);
    expect(text).toContain("Amount due");
    expect(text).toContain("Pay this invoice");
    expect(text).toContain("Powered by Village");
    expect(text).not.toMatch(/Page\s+\d+\s+of\s+\d+/);
  }, 60_000);

  it("paginates a 20-line invoice with running header and page numbers", async () => {
    const data = typicalInvoice(20);
    const buffer = await renderInvoicePdfFromData(data, INVOICE_URL, NOW);
    expect(countPdfPages(buffer)).toBeGreaterThanOrEqual(2);

    const text = await extractText(buffer);
    expect(text).toMatch(/Page\s+1\s+of\s+\d+/);
    expect(text).toMatch(/Page\s+2\s+of\s+\d+/);
    expect(text).toContain("Powered by Village");
    // Continuation header (page 2+) uses business · Invoice · number.
    expect(text).toContain("Avery's Home Services · Invoice");
    expect(text).toContain(data.invoiceNumber);
    // Line items still present and totals/CTA not dropped.
    expect(text).toContain("Add-on 19");
    expect(text).toContain("Total");
    expect(text).toContain("Pay this invoice");
  }, 60_000);
});
