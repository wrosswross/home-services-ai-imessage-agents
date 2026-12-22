import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/env", () => ({
  env: { APP_URL: "https://comms.example.com" },
}));

vi.mock("@/lib/prisma", () => ({ prisma: {} }));

import { buildQuoteViewModel } from "@/lib/documents/quote-view-model";
import {
  buildSampleQuoteDocumentData,
  readSampleLineItems,
} from "@/lib/prospect/sample-quote-pdf";

const createdAt = new Date("2026-10-02T12:00:00.000Z");
const draft = {
  businessName: "Chaffee Lawn & Garden",
  phoneE164: "+14045550101",
  email: "emma@example.com",
  serviceArea: "Decatur, GA",
} as never;
const quote = {
  token: "tok",
  customerName: "Dana Brooks",
  customerAddress: "412 Oak St",
  notes: null,
  createdAt,
  lineItems: [
    { name: "Spring cleanup", unitPriceCents: 32500, quantity: 1, unitLabel: null },
    { name: "Mulch", unitPriceCents: 8500, quantity: 4, unitLabel: "yard" },
  ],
} as never;

describe("sample quote document", () => {
  it("brands with the prospect's business and totals the lines", () => {
    const data = buildSampleQuoteDocumentData(quote, draft);
    expect(data.provider.businessName).toBe("Chaffee Lawn & Garden");
    expect(data.totalCents).toBe(66500);
    expect(data.status).toBe("sample");
  });

  it("shows a Sample badge and no approve button", () => {
    const vm = buildQuoteViewModel(buildSampleQuoteDocumentData(quote, draft), {
      publicUrl: "https://comms.example.com/api/documents/sample-quote/tok",
      now: createdAt,
    });
    expect(vm.summary.badge).toEqual({ text: "Sample", tone: "warning" });
    expect(vm.action).toBeUndefined();
  });

  it("drops malformed line items", () => {
    expect(readSampleLineItems([{ name: "ok", unitPriceCents: 100 }, { name: 3 }, null])).toEqual([
      { name: "ok", unitPriceCents: 100, quantity: 1, unitLabel: null },
    ]);
  });
});
