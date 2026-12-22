import { describe, it, expect } from "vitest";

import type { QuoteDocumentData } from "@/lib/documents/document-data";
import { buildQuoteViewModel } from "@/lib/documents/quote-view-model";

const NOW = new Date("2026-07-23T15:00:00.000Z");
const PUBLIC_URL = "https://village.example.com/quotes/tok_quote";

function bareProvider(): QuoteDocumentData["provider"] {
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

function bareQuote(
  overrides: Partial<QuoteDocumentData> = {},
): QuoteDocumentData {
  return {
    customerName: "Grace Hopper",
    customerEmail: null,
    customerPhone: null,
    customerAddress: null,
    subtotalCents: 0,
    serviceFeeCents: 0,
    totalCents: 22000,
    status: "sent",
    notes: null,
    validUntil: null,
    sentAt: null,
    respondedAt: null,
    createdAt: "2026-07-01T12:00:00.000Z",
    token: "tok_quote",
    provider: bareProvider(),
    lineItems: [],
    ...overrides,
  };
}

describe("buildQuoteViewModel", () => {
  it("barebones quote shows Pending badge and CTA without a signature block", () => {
    const data = bareQuote();
    const vm = buildQuoteViewModel(data, { publicUrl: PUBLIC_URL, now: NOW });
    expect(vm.summary.headlineLabel).toBe("Total quote");
    expect(vm.summary.headlineValue).toBe("$220.00");
    expect(vm.summary.badge).toEqual({ text: "Pending", tone: "warning" });
    expect(vm.summary.meta.map((m) => m.label)).toEqual(["Prepared"]);
    expect(
      vm.summary.meta.find((m) => m.label === "Valid until"),
    ).toBeUndefined();
    expect(vm.expiredBanner).toBeUndefined();
    expect(vm.lineItems).toEqual([]);
    expect(vm.totals.rows).toEqual([
      { label: "Subtotal", valueCents: 22000 },
      { label: "Tax", valueCents: 0 },
      { label: "Total", kind: "total", valueCents: 22000 },
    ]);
    expect(vm.acceptance).toBeUndefined();
    expect(vm.action).toEqual({
      variant: "cta",
      ctaLabel: "Review and approve - $220.00",
      url: PUBLIC_URL,
      qrCaption: "Scan to approve",
      detailLine: "Approve online in seconds. No account needed.",
      termsHeading: "Terms",
      termsLines: [],
    });
    expect(vm.header.documentLabel).toBe("Quote");
    expect(vm.header.documentNumber).toMatch(/^Quote · /);
    expect(vm.header.documentNumber).not.toContain("_");
    expect(vm.footerReference).toBe("Quote · Village Provider");
    expect(vm.inclusions).toBeUndefined();
    expect(vm.exclusions).toBeUndefined();
  });

  it("expired quote (valid_until past, status sent) shows banner and suppresses CTA/signature", () => {
    const vm = buildQuoteViewModel(
      bareQuote({
        status: "sent",
        validUntil: "2026-07-01T00:00:00.000Z",
      }),
      { publicUrl: PUBLIC_URL, now: NOW },
    );

    expect(vm.summary.badge).toEqual({ text: "Expired", tone: "danger" });
    expect(vm.expiredBanner).toMatch(/^This quote expired on /);
    expect(vm.expiredBanner).toMatch(/Contact us for updated pricing\.$/);
    expect(vm.action).toBeUndefined();
    expect(vm.acceptance).toBeUndefined();
  });

  it("approved quote shows acceptance record and no CTA/signature", () => {
    const vm = buildQuoteViewModel(
      bareQuote({
        status: "accepted",
        respondedAt: "2026-07-05T16:30:00.000Z",
        validUntil: "2026-08-01T00:00:00.000Z",
      }),
      { publicUrl: PUBLIC_URL, now: NOW },
    );

    expect(vm.summary.badge).toEqual({ text: "Approved", tone: "success" });
    expect(vm.acceptance).toEqual({
      record: expect.stringMatching(/^Approved by Grace Hopper on /),
    });
    expect(vm.acceptance?.record).toMatch(/Jul/);
    expect(vm.action).toBeUndefined();
    expect(vm.expiredBanner).toBeUndefined();
  });

  it("uses custom documentLabel in headline", () => {
    const vm = buildQuoteViewModel(bareQuote(), {
      publicUrl: PUBLIC_URL,
      now: NOW,
      documentLabel: "Estimate",
    });
    expect(vm.header.documentLabel).toBe("Estimate");
    expect(vm.summary.headlineLabel).toBe("Total estimate");
  });

  it("links provider identity to its Village booking page", () => {
    const vm = buildQuoteViewModel(
      bareQuote({
        provider: {
          ...bareProvider(),
          businessName: "Graceful Services",
          externalWebsite: "graceful.example",
          slug: "graceful-services",
          storefrontEnabled: true,
        },
      }),
      { publicUrl: PUBLIC_URL, now: NOW },
    );

    expect(vm.header.providerUrl).toBe(
      "https://village.example.com/s/graceful-services",
    );
    expect(vm.footerProviderUrl).toBe(
      "https://village.example.com/s/graceful-services",
    );
  });
});
