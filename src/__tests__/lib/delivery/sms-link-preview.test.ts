import { describe, it, expect, vi, beforeEach } from "vitest";

const mockSend = vi.hoisted(() => vi.fn());

vi.mock("@/lib/channels/blooio/adapter", () => ({
  blooioAdapter: { send: mockSend },
}));

vi.mock("@/lib/env", () => ({
  env: {
    APP_URL: "https://app.test",
    VILLAGE_APP_URL: "https://village.example.com",
  },
}));

import {
  blooioSendSmsPreferLinkPreview,
  blooioSendWithLinkPreview,
  extractPublicVillageUrls,
  splitCaptionAndUrl,
  attachDeferredDocumentPreview,
  deferredDocumentPreviewUrls,
  DOCUMENT_PREVIEW_FALLBACK_QUESTION,
} from "@/lib/delivery/sms-link-preview";
import { localizeProviderCopy } from "@/lib/locale/localize-provider-copy";
import { PROVIDER_PREVIEW_ATTACHED_MARKER } from "@/lib/tools/provider/document-create-result";

beforeEach(() => {
  vi.clearAllMocks();
  mockSend.mockResolvedValue({ messageSid: "sid-1", status: "accepted" });
});

describe("extractPublicVillageUrls", () => {
  it("finds quote, invoice, review, and storefront URLs", () => {
    const text = [
      "See https://village.example.com/quotes/tok-q",
      "and https://village.example.com/invoices/tok-i",
      "or https://village.example.com/reviews/tok-r",
      "or https://village.example.com/s/acme",
    ].join(" ");
    expect(extractPublicVillageUrls(text)).toEqual([
      "https://village.example.com/quotes/tok-q",
      "https://village.example.com/invoices/tok-i",
      "https://village.example.com/reviews/tok-r",
      "https://village.example.com/s/acme",
    ]);
  });

  it("ignores unrelated hosts", () => {
    expect(extractPublicVillageUrls("https://example.com/quotes/x")).toEqual([]);
  });
});

describe("splitCaptionAndUrl", () => {
  it("splits caption from a single Village URL", () => {
    const split = splitCaptionAndUrl(
      "Invoice INV-0004 for Bryce Tran, $115: https://village.example.com/invoices/tok Want any changes?",
    );
    expect(split).toEqual({
      caption: "Invoice INV-0004 for Bryce Tran, $115: Want any changes?",
      url: "https://village.example.com/invoices/tok",
    });
  });

  it("returns empty caption when body is URL-only", () => {
    expect(splitCaptionAndUrl("https://village.example.com/invoices/tok")).toEqual({
      caption: "",
      url: "https://village.example.com/invoices/tok",
    });
  });

  it("returns null when there is no URL", () => {
    expect(splitCaptionAndUrl("Hello there")).toBeNull();
  });

  it("splits a Google review URL so iMessage can unfurl it", () => {
    expect(
      splitCaptionAndUrl(
        "Thanks again for having us. A Google review would mean a lot.\n\nhttps://g.page/r/abc",
      ),
    ).toEqual({
      caption: "Thanks again for having us. A Google review would mean a lot.",
      url: "https://g.page/r/abc",
    });
  });

  it("returns null when there are multiple Village URLs", () => {
    expect(
      splitCaptionAndUrl(
        "https://village.example.com/quotes/a https://village.example.com/invoices/b",
      ),
    ).toBeNull();
  });
});

describe("blooioSendWithLinkPreview", () => {
  it("sends caption then URL-only", async () => {
    mockSend
      .mockResolvedValueOnce({ messageSid: "sid-cap", status: "accepted" })
      .mockResolvedValueOnce({ messageSid: "sid-url", status: "accepted" });

    const result = await blooioSendWithLinkPreview({
      fromPhoneE164: "+14041000005",
      toPhoneE164: "+14045551212",
      caption: "Invoice ready",
      url: "https://village.example.com/invoices/tok",
    });

    expect(result.status).toBe("accepted");
    expect(result.messageSid).toBe("sid-url");
    expect(mockSend).toHaveBeenCalledTimes(2);
    expect(mockSend.mock.calls[0]![0]).toMatchObject({ body: "Invoice ready" });
    expect(mockSend.mock.calls[1]![0]).toMatchObject({
      body: "https://village.example.com/invoices/tok",
    });
  });

  it("skips caption send when caption is empty", async () => {
    await blooioSendWithLinkPreview({
      fromPhoneE164: "+14041000005",
      toPhoneE164: "+14045551212",
      caption: "",
      url: "https://village.example.com/invoices/tok",
    });
    expect(mockSend).toHaveBeenCalledTimes(1);
    expect(mockSend.mock.calls[0]![0].body).toBe(
      "https://village.example.com/invoices/tok",
    );
  });
});

describe("blooioSendSmsPreferLinkPreview", () => {
  it("splits freeform bodies with one Village URL", async () => {
    await blooioSendSmsPreferLinkPreview({
      fromPhoneE164: "+14041000005",
      toPhoneE164: "+14045551212",
      body: "Pay here: https://village.example.com/invoices/tok thanks",
    });
    expect(mockSend).toHaveBeenCalledTimes(2);
    expect(mockSend.mock.calls[0]![0].body).toBe("Pay here: thanks");
    expect(mockSend.mock.calls[1]![0].body).toBe(
      "https://village.example.com/invoices/tok",
    );
  });

  it("sends once when there is no Village URL", async () => {
    await blooioSendSmsPreferLinkPreview({
      fromPhoneE164: "+14041000005",
      toPhoneE164: "+14045551212",
      body: "On my way",
    });
    expect(mockSend).toHaveBeenCalledTimes(1);
    expect(mockSend.mock.calls[0]![0].body).toBe("On my way");
  });

  it("sends an array body as one request and does not URL-split", async () => {
    await blooioSendSmsPreferLinkPreview({
      fromPhoneE164: "+14041000005",
      toPhoneE164: "+14045551212",
      body: [
        "Pay here",
        "https://village.example.com/invoices/tok",
      ],
      idempotencyKey: "inbound-reply:msg-1",
    });
    expect(mockSend).toHaveBeenCalledTimes(1);
    expect(mockSend).toHaveBeenCalledWith({
      fromPhoneE164: "+14041000005",
      toPhoneE164: "+14045551212",
      body: ["Pay here", "https://village.example.com/invoices/tok"],
      idempotencyKey: "inbound-reply:msg-1",
    });
  });
});

const draftInvoiceCall = (token: string) => ({
  name: "draft_invoice",
  result:
    `OK: Receipt created. Not delivered to the customer yet.\n` +
    `Customer: Bryce Tran\nLink: https://village.example.com/invoices/${token}\n` +
    `Delivery: none (provider_preview_only)\n${PROVIDER_PREVIEW_ATTACHED_MARKER} automatically`,
});

/** A draft_invoice result as formatDocumentCreateResult writes it, with its number. */
const numberedDraftInvoiceCall = (
  token: string,
  number: string,
  opts: { customer?: string; replaces?: string } = {},
) => ({
  name: "draft_invoice",
  result:
    `OK: Invoice created. Not delivered to the customer yet.\n` +
    `Customer: ${opts.customer ?? "Rachid Amar"}\nInvoice: ${number}\nTotal: $30.00\n` +
    `Link: https://village.example.com/invoices/${token}\n` +
    `Delivery: none (provider_preview_only)\n${PROVIDER_PREVIEW_ATTACHED_MARKER} automatically` +
    (opts.replaces
      ? `\n${opts.replaces} Tell the provider it was corrected, not that a second invoice was added.`
      : ""),
});

describe("deferredDocumentPreviewUrls", () => {
  it("collects Links from draft_* results with an attached preview", () => {
    expect(
      deferredDocumentPreviewUrls([
        { name: "lookup_customer", result: "Bryce Tran" },
        draftInvoiceCall("tok1"),
      ]),
    ).toEqual(["https://village.example.com/invoices/tok1"]);
  });

  it("ignores drafts without the attached marker (app chat)", () => {
    expect(
      deferredDocumentPreviewUrls([
        {
          name: "draft_invoice",
          result:
            "OK:\nLink: https://village.example.com/invoices/tok\nProvider preview: shown in Village chat",
        },
      ]),
    ).toEqual([]);
  });
});

describe("attachDeferredDocumentPreview", () => {
  it("puts the question and the Link in one body, Link last", () => {
    const out = attachDeferredDocumentPreview(
      "Receipt for $50 made, goes out as paid. Want any changes, or should I send it?",
      [draftInvoiceCall("tok1")],
    );
    expect(out.url).toBe("https://village.example.com/invoices/tok1");
    expect(out.body).toBe(
      "Receipt for $50 made, goes out as paid. Want any changes, or should I send it?\nhttps://village.example.com/invoices/tok1",
    );
  });

  it("does not duplicate a Link the model pasted itself", () => {
    const out = attachDeferredDocumentPreview(
      "Here it is: https://village.example.com/invoices/tok1 Send it?",
      [draftInvoiceCall("tok1")],
    );
    expect(out.body.match(/invoices\/tok1/g)).toHaveLength(1);
    expect(out.body.endsWith("https://village.example.com/invoices/tok1")).toBe(true);
  });

  it("asks the send question when the reply text is empty", () => {
    const out = attachDeferredDocumentPreview("", [draftInvoiceCall("tok1")]);
    expect(out.body).toBe(
      `${DOCUMENT_PREVIEW_FALLBACK_QUESTION}\nhttps://village.example.com/invoices/tok1`,
    );
  });

  it("uses the newest draft when a correction replaced (voided) the first", () => {
    const out = attachDeferredDocumentPreview("Fixed, $30 now. Send it?", [
      numberedDraftInvoiceCall("old", "INV-0024"),
      numberedDraftInvoiceCall("new", "INV-0025", {
        replaces: "This replaces draft INV-0024, which is now voided.",
      }),
    ]);
    expect(out.url).toBe("https://village.example.com/invoices/new");
    expect(out.body).toBe(
      "Fixed, $30 now. Send it?\nhttps://village.example.com/invoices/new",
    );
    expect(out.body).not.toContain("invoices/old");
  });

  // Production: two invoices in one turn got only the newest Link on the
  // reply, then a separate English "send it?" bubble carrying the other.
  it("attaches every draft Link from the turn to the model's own message", () => {
    const out = attachDeferredDocumentPreview(
      "Listo, las dos facturas están hechas. ¿Las envío?",
      [
        numberedDraftInvoiceCall("rachid", "INV-0101"),
        numberedDraftInvoiceCall("alan", "INV-0102", { customer: "Alan Pike" }),
      ],
    );
    expect(out.body).toBe(
      "Listo, las dos facturas están hechas. ¿Las envío?\n" +
        "https://village.example.com/invoices/rachid\n" +
        "https://village.example.com/invoices/alan",
    );
    expect(out.urls).toEqual([
      "https://village.example.com/invoices/rachid",
      "https://village.example.com/invoices/alan",
    ]);
    expect(out.url).toBe("https://village.example.com/invoices/alan");
    expect(out.body).not.toContain(DOCUMENT_PREVIEW_FALLBACK_QUESTION);
  });

  it("drops only the voided drafts when a swap re-drafted both customers", () => {
    const urls = deferredDocumentPreviewUrls([
      numberedDraftInvoiceCall("a1", "INV-0101"),
      numberedDraftInvoiceCall("b1", "INV-0102", { customer: "Alan Pike" }),
      numberedDraftInvoiceCall("a2", "INV-0103", {
        replaces: "This replaces draft INV-0101, which is now voided.",
      }),
      numberedDraftInvoiceCall("b2", "INV-0104", {
        customer: "Alan Pike",
        replaces: "This replaces drafts INV-0100 and INV-0102, which are now voided.",
      }),
    ]);
    expect(urls).toEqual([
      "https://village.example.com/invoices/a2",
      "https://village.example.com/invoices/b2",
    ]);
  });

  it("asks the send question in the provider's language when the reply is empty", () => {
    const spanish = localizeProviderCopy("document_preview_send_question", "es");
    expect(spanish).toBe("¿Quieres algún cambio, o la envío?");

    const out = attachDeferredDocumentPreview(
      "",
      [draftInvoiceCall("tok1")],
      new Set(),
      spanish,
    );
    expect(out.body).toBe(
      "¿Quieres algún cambio, o la envío?\nhttps://village.example.com/invoices/tok1",
    );
  });

  it("skips a Link already attached earlier this turn", () => {
    const url = "https://village.example.com/invoices/tok1";
    const out = attachDeferredDocumentPreview("Anything else?", [draftInvoiceCall("tok1")], new Set([url]));
    expect(out).toEqual({ body: "Anything else?", url: null, urls: [] });
  });

  it("attaches only the Links not already sent this turn", () => {
    const first = "https://village.example.com/invoices/rachid";
    const out = attachDeferredDocumentPreview(
      "And Alan's is ready too.",
      [
        numberedDraftInvoiceCall("rachid", "INV-0101"),
        numberedDraftInvoiceCall("alan", "INV-0102", { customer: "Alan Pike" }),
      ],
      new Set([first]),
    );
    expect(out.body).toBe(
      "And Alan's is ready too.\nhttps://village.example.com/invoices/alan",
    );
    expect(out.urls).toEqual(["https://village.example.com/invoices/alan"]);
  });

  it("leaves storefront URLs alone", () => {
    const body = "Book here: https://village.example.com/s/acme";
    expect(attachDeferredDocumentPreview(body, [])).toEqual({ body, url: null, urls: [] });
  });
});

describe("blooioSendSmsPreferLinkPreview keepLinkInline", () => {
  it("sends question + Link as ONE message so they cannot arrive out of order", async () => {
    await blooioSendSmsPreferLinkPreview({
      fromPhoneE164: "+14041000005",
      toPhoneE164: "+14045551212",
      body: "Want any changes, or should I send it?\nhttps://village.example.com/invoices/tok",
      keepLinkInline: true,
    });
    expect(mockSend).toHaveBeenCalledTimes(1);
    expect(mockSend.mock.calls[0]![0].body).toBe(
      "Want any changes, or should I send it?\nhttps://village.example.com/invoices/tok",
    );
  });
});
