import { describe, it, expect } from "vitest";

import {
  buildProviderPreviewParts,
  buildProviderPreviewSms,
  formatDocumentCreateResult,
} from "@/lib/tools/provider/document-create-result";

describe("document-create-result", () => {
  it("reports provider_preview_only when nothing was delivered to the customer", () => {
    const body = formatDocumentCreateResult({
      kind: "invoice",
      customerName: "Sandra Turley",
      documentNumber: "INV-0013",
      formattedTotal: "$350.00",
      publicPageUrl: "https://app.test/invoices/tok",
      pdfUrl: "https://app.test/api/documents/invoice/tok",
      customerPhone: "+14045551212",
      customerEmail: null,
      textedOk: false,
      emailedOk: false,
      providerPreviewAttached: true,
    });

    expect(body).toContain("Not delivered to the customer yet");
    expect(body).toContain("Link: https://app.test/invoices/tok");
    expect(body).toContain("Delivery: none (provider_preview_only)");
    expect(body).toContain("IMPORTANT:");
    expect(body).toContain("Provider preview: Link attached to your reply");
    expect(body).toContain("Do NOT paste the Link URL");
    expect(body).toContain("End with the send question");
    // The owner's link never counts as the customer opening it.
    expect(body).toMatch(/^Link: \S+\?preview=1$/m);
    expect(body).toContain("send_quote or send_invoice");
    expect(body).not.toContain("sent as PDF");
  });

  it("tells the app-chat agent to include the Link (no SMS-hide)", () => {
    const body = formatDocumentCreateResult({
      kind: "quote",
      customerName: "Sandra Turley",
      formattedTotal: "$350.00",
      publicPageUrl: "https://app.test/quotes/tok",
      pdfUrl: "https://app.test/api/documents/quote/tok",
      customerPhone: "+14045551212",
      customerEmail: null,
      textedOk: false,
      emailedOk: false,
      providerPreviewAttached: false,
      surface: "app",
    });
    expect(body).toContain("shown in Village chat");
    expect(body).toContain("Include the Link URL in your Village chat reply");
    expect(body).not.toContain("Do NOT paste the Link URL");
  });

  it("asks to paste Link when there is no attached preview", () => {
    const body = formatDocumentCreateResult({
      kind: "invoice",
      customerName: "Sandra Turley",
      documentNumber: "INV-0013",
      formattedTotal: "$350.00",
      publicPageUrl: "https://app.test/invoices/tok",
      pdfUrl: "https://app.test/api/documents/invoice/tok",
      customerPhone: "+14045551212",
      customerEmail: null,
      textedOk: false,
      emailedOk: false,
      providerPreviewAttached: false,
    });
    expect(body).toContain("Provider preview: none");
    expect(body).toContain("Paste the Link URL in your reply");
  });

  it("reports texted delivery honestly", () => {
    const body = formatDocumentCreateResult({
      kind: "invoice",
      customerName: "Sandra Turley",
      documentNumber: "INV-0013",
      formattedTotal: "$350.00",
      publicPageUrl: "https://app.test/invoices/tok",
      pdfUrl: "https://app.test/api/documents/invoice/tok",
      customerPhone: "+14045551212",
      customerEmail: null,
      textedOk: true,
      emailedOk: false,
      providerPreviewAttached: true,
    });

    expect(body).toContain("texted customer (+14045551212)");
    expect(body).toContain("Delivery: texted customer (+14045551212)");
  });

  it("builds provider preview parts with caption and URL", () => {
    const parts = buildProviderPreviewParts({
      kind: "invoice",
      documentNumber: "INV-0013",
      customerName: "Sandra Turley",
      formattedTotal: "$350.00",
      publicPageUrl: "https://app.test/invoices/tok",
    });
    expect(parts.caption).toContain("INV-0013");
    expect(parts.caption).toContain("Reply if you want any changes");
    expect(parts.caption).not.toContain("https://");
    expect(parts.url).toBe("https://app.test/invoices/tok");
  });

  it("previews an already-paid invoice as a receipt with nothing due", () => {
    const parts = buildProviderPreviewParts({
      kind: "invoice",
      documentNumber: "INV-0020",
      customerName: "Toulai Ak",
      formattedTotal: "$125.00",
      publicPageUrl: "https://app.test/invoices/tok",
      isPaid: true,
    });
    expect(parts.caption).toContain("Receipt INV-0020 for Toulai Ak - $125.00");
    expect(parts.caption).toContain("Marked paid, so nothing will be due.");
    expect(parts.caption).not.toContain("Invoice INV-0020");
  });

  it("tells the agent a paid invoice sends as a receipt", () => {
    const body = formatDocumentCreateResult({
      kind: "invoice",
      customerName: "Toulai Ak",
      documentNumber: "INV-0020",
      formattedTotal: "$125.00",
      publicPageUrl: "https://app.test/invoices/tok",
      pdfUrl: "https://app.test/api/documents/invoice/tok",
      customerPhone: "+14045551212",
      customerEmail: null,
      textedOk: false,
      emailedOk: false,
      providerPreviewAttached: true,
      isPaid: true,
    });

    expect(body).toContain("Receipt created.");
    expect(body).toContain("Receipt: INV-0020");
    expect(body).toContain("no Pay button, no payment reminders");
  });

  it("builds a legacy single-string preview for compatibility", () => {
    const sms = buildProviderPreviewSms({
      kind: "invoice",
      documentNumber: "INV-0013",
      customerName: "Sandra Turley",
      formattedTotal: "$350.00",
      publicPageUrl: "https://app.test/invoices/tok",
    });
    expect(sms).toContain("INV-0013");
    expect(sms).toContain("https://app.test/invoices/tok");
    expect(sms).toContain("Reply if you want any changes");
  });
});
