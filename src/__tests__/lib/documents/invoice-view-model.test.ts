import { describe, it, expect } from "vitest";

import type { InvoiceDocumentData } from "@/lib/documents/document-data";
import { buildInvoiceViewModel } from "@/lib/documents/invoice-view-model";

const NOW = new Date("2026-07-23T15:00:00.000Z");
const PUBLIC_URL = "https://village.example.com/invoices/tok_test";

function bareProvider(): InvoiceDocumentData["provider"] {
  return {
    businessName: null,
    phone: null,
    profilePhotoUrl: null,
    neighborhood: null,
    email: null,
    externalWebsite: null,
    slug: null,
    storefrontEnabled: false,
  };
}

function bareInvoice(
  overrides: Partial<InvoiceDocumentData> = {},
): InvoiceDocumentData {
  return {
    invoiceNumber: "INV-0001",
    customerName: "Ada Lovelace",
    customerEmail: null,
    customerPhone: null,
    customerAddress: null,
    subtotalCents: 0,
    serviceFeeCents: 0,
    totalCents: 11500,
    tipCents: 0,
    status: "sent",
    notes: null,
    token: "tok_test",
    sentAt: null,
    dueAt: null,
    paidAt: null,
    createdAt: "2026-07-01T12:00:00.000Z",
    quoteId: null,
    linkedQuoteRespondedAt: null,
    linkedQuoteStatus: null,
    provider: bareProvider(),
    lineItems: [],
    photos: [],
    ...overrides,
  };
}

describe("buildInvoiceViewModel", () => {
  it("barebones invoice collapses optional fields and keeps CTA", () => {
    const vm = buildInvoiceViewModel(bareInvoice(), {
      publicUrl: PUBLIC_URL,
      now: NOW,
    });

    expect(vm.summary.headlineLabel).toBe("Amount due");
    expect(vm.summary.headlineValue).toBe("$115.00");
    expect(vm.summary.headlineMuted).toBe(false);
    expect(vm.summary.badge).toEqual({ text: "Unpaid", tone: "warning" });
    expect(vm.summary.meta.map((m) => m.label)).toEqual(["Issued"]);
    expect(vm.summary.meta.find((m) => m.label === "Due date")).toBeUndefined();

    expect(vm.billTo).toEqual({
      label: "Bill to",
      name: "Ada Lovelace",
      phone: undefined,
      email: undefined,
      address: undefined,
    });
    expect(vm.lineItems).toEqual([]);
    expect(vm.totals.rows).toEqual([
      { label: "Subtotal", valueCents: 11500 },
      { label: "Tax", valueCents: 0 },
      { label: "Total", kind: "total", valueCents: 11500 },
    ]);
    expect(vm.notes).toBeUndefined();
    expect(vm.quoteLinkage).toBeUndefined();
    expect(vm.photos).toEqual([]);
    expect(vm.action).toEqual({
      variant: "cta",
      ctaLabel: "Pay this invoice - $115.00",
      url: PUBLIC_URL,
      qrCaption: "Scan to pay",
      detailLine: "Card, bank transfer, or Apple Pay. No account needed.",
      termsHeading: "Questions",
      termsLines: [],
    });
    expect(vm.header.businessName).toBe("Village Provider");
    expect(vm.header.documentNumber).toBe("INV-0001");
    expect(vm.footerReference).toBe("INV-0001 · Village Provider");
  });

  it("paid invoice mutes headline, shows Paid badge/date, and swaps the pay CTA for a receipt", () => {
    const vm = buildInvoiceViewModel(
      bareInvoice({
        status: "paid",
        paidAt: "2026-07-10T18:00:00.000Z",
        sentAt: "2026-07-02T12:00:00.000Z",
        provider: { ...bareProvider(), businessName: "Shine Co" },
      }),
      { publicUrl: PUBLIC_URL, now: NOW },
    );

    expect(vm.summary.headlineLabel).toBe("Amount paid");
    expect(vm.summary.headlineMuted).toBe(true);
    expect(vm.summary.badge).toEqual({ text: "Paid", tone: "success" });
    expect(vm.summary.meta).toContainEqual({
      label: "Paid",
      value: expect.stringMatching(/Jul/),
    });
    // Never show a Pay button for money already collected: archive/receipt
    // keeps paid-in-full copy and a small online URL/QR, not a faux button.
    expect(vm.header.documentLabel).toBe("Receipt");
    expect(vm.action?.variant).toBe("archive");
    expect(vm.action?.ctaLabel).toBeUndefined();
    expect(vm.action?.qrCaption).toBe("View online");
    expect(vm.action?.url).toBe(PUBLIC_URL);
    expect(vm.action?.detailLine).toMatch(
      /^Paid in full on .*\. Nothing is due\. Thank you for your business\.$/,
    );
    expect(vm.footerReference).toBe("INV-0001 · Shine Co");
  });

  it("draft with paidAt renders as a receipt before send", () => {
    const vm = buildInvoiceViewModel(
      bareInvoice({
        status: "draft",
        paidAt: "2026-07-27T14:00:00.000Z",
        provider: { ...bareProvider(), businessName: "Shine Co" },
      }),
      { publicUrl: PUBLIC_URL, now: NOW },
    );

    expect(vm.header.documentLabel).toBe("Receipt");
    expect(vm.summary.headlineLabel).toBe("Amount paid");
    expect(vm.summary.badge).toEqual({ text: "Paid", tone: "success" });
    expect(vm.action?.variant).toBe("archive");
    expect(vm.action?.ctaLabel).toBeUndefined();
    expect(vm.summary.meta.some((m) => m.label === "Due date")).toBe(false);
  });

  it("keeps the pay CTA for unpaid invoices even when labeled archive", () => {
    const vm = buildInvoiceViewModel(bareInvoice(), {
      publicUrl: PUBLIC_URL,
      now: NOW,
      presentation: "archive",
    });

    expect(vm.action?.variant).toBe("cta");
    expect(vm.action?.ctaLabel).toBe("Pay this invoice - $115.00");
  });

  it("structures provider location from neighborhood", () => {
    const vm = buildInvoiceViewModel(
      bareInvoice({
        provider: { ...bareProvider(), neighborhood: "  Denver,  CO  " },
      }),
      { publicUrl: PUBLIC_URL, now: NOW },
    );

    expect(vm.header.cityState).toBe("Denver, CO");
  });

  it("links provider identity to its Village booking page", () => {
    const vm = buildInvoiceViewModel(
      bareInvoice({
        provider: {
          ...bareProvider(),
          slug: "shine-co",
          storefrontEnabled: true,
        },
      }),
      { publicUrl: PUBLIC_URL, now: NOW },
    );

    expect(vm.header.providerUrl).toBe("https://village.example.com/s/shine-co");
    expect(vm.footerProviderUrl).toBe("https://village.example.com/s/shine-co");
  });

  it("cancelled invoice has no action footer at all", () => {
    const vm = buildInvoiceViewModel(bareInvoice({ status: "cancelled" }), {
      publicUrl: PUBLIC_URL,
      now: NOW,
    });

    expect(vm.action).toBeUndefined();
    expect(vm.header.documentLabel).toBe("Invoice");
  });

  it("marks overdue when due_at is past and status is sent", () => {
    const vm = buildInvoiceViewModel(
      bareInvoice({
        status: "sent",
        dueAt: "2026-07-01T16:00:00.000Z",
      }),
      { publicUrl: PUBLIC_URL, now: NOW },
    );

    expect(vm.summary.badge).toEqual({ text: "Overdue", tone: "danger" });
    expect(vm.summary.meta[0]?.label).toBe("Due date");
    expect(vm.summary.meta[0]?.value).toMatch(/2026/);
    expect(vm.action).toBeDefined();
  });

  it("builds quote linkage when quote_id and responded_at are present", () => {
    const vm = buildInvoiceViewModel(
      bareInvoice({
        quoteId: "quote-uuid",
        linkedQuoteRespondedAt: "2026-06-15T10:00:00.000Z",
        linkedQuoteStatus: "accepted",
      }),
      { publicUrl: PUBLIC_URL, now: NOW },
    );

    expect(vm.quoteLinkage).toMatch(/^Per accepted quote, accepted /);
    expect(vm.quoteLinkage).toMatch(/Jun/);
  });

  it("builds quote linkage without accepted date when responded_at is missing", () => {
    const vm = buildInvoiceViewModel(
      bareInvoice({
        quoteId: "quote-uuid",
        linkedQuoteRespondedAt: null,
        linkedQuoteStatus: "accepted",
      }),
      { publicUrl: PUBLIC_URL, now: NOW },
    );

    expect(vm.quoteLinkage).toBe("Per accepted quote");
  });

  it("does not claim acceptance when the linked quote is still open", () => {
    const vm = buildInvoiceViewModel(
      bareInvoice({
        quoteId: "quote-uuid",
        linkedQuoteRespondedAt: null,
        linkedQuoteStatus: "sent",
      }),
      { publicUrl: PUBLIC_URL, now: NOW },
    );

    expect(vm.quoteLinkage).toBe("Per quote");
    expect(vm.quoteLinkage).not.toMatch(/accepted/i);
  });
});
