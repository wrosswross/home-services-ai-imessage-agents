import { describe, it, expect, vi, beforeEach } from "vitest";

const mockMarkInvoiceSent = vi.hoisted(() => vi.fn());
const mockMarkQuoteSent = vi.hoisted(() => vi.fn());
const mockRenderQuotePdf = vi.hoisted(() => vi.fn());
const mockPatchQuoteCustomerEmail = vi.hoisted(() => vi.fn());
const mockLookupCustomer = vi.hoisted(() => vi.fn());
const mockSendAttachments = vi.hoisted(() => vi.fn());
const mockSendOutboundEmail = vi.hoisted(() => vi.fn());
const mockRenderInvoicePdf = vi.hoisted(() => vi.fn());
const mockChannelEndpointFindFirst = vi.hoisted(() => vi.fn());
const mockInngestSend = vi.hoisted(() => vi.fn());
const mockFindIdempotent = vi.hoisted(() => vi.fn());
const mockClaimReceipt = vi.hoisted(() => vi.fn());
const mockCompleteReceipt = vi.hoisted(() => vi.fn());
const mockPreferencesFindUnique = vi.hoisted(() => vi.fn());
const mockRecordInvoiceSendFailure = vi.hoisted(() => vi.fn());
const mockClearInvoiceSendFailure = vi.hoisted(() => vi.fn());
const mockPatchInvoiceCustomerEmail = vi.hoisted(() => vi.fn());

vi.mock("@/lib/env", () => ({ env: { APP_URL: "http://localhost:3000" } }));
vi.mock("@/lib/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock("@/lib/prisma", () => ({
  prisma: {
    channelEndpoint: { findFirst: mockChannelEndpointFindFirst },
    conversation: {
      findFirst: vi.fn(),
      findMany: vi.fn().mockResolvedValue([]),
    },
    conversationEvent: { create: vi.fn() },
    message: { create: vi.fn().mockResolvedValue({ id: "msg-row" }) },
    transportLedger: { create: vi.fn() },
    inboxTask: {
      findMany: vi.fn().mockResolvedValue([]),
      findFirst: vi.fn().mockResolvedValue(null),
      update: vi.fn(),
    },
    providerPreferences: { findUnique: mockPreferencesFindUnique },
  },
}));
vi.mock("@/lib/inngest", () => ({ inngest: { send: mockInngestSend } }));
vi.mock("@/lib/channels/blooio/adapter", () => ({
  blooioAdapter: {
    sendAttachments: mockSendAttachments,
    send: vi.fn(),
    sendMedia: vi.fn(),
  },
}));
vi.mock("@/lib/delivery/customer-provider-group", () => ({
  resolveCustomerCoordinationSmsTarget: vi.fn().mockResolvedValue({
    chatId: "+14045550100",
    conversationId: null,
    isGroup: false,
    fromPhoneE164: "+15550009999",
  }),
}));
vi.mock("@/lib/delivery/dispatch-idempotency", () => ({
  findIdempotentDispatch: mockFindIdempotent,
  recordIdempotentDispatch: vi.fn(),
}));
vi.mock("@/lib/delivery/sms-link-preview", () => ({
  blooioSendWithLinkPreview: vi
    .fn()
    .mockResolvedValue({ messageSid: "msg-url", status: "accepted" }),
}));
vi.mock("@/lib/channels/agentmail/outbound", () => ({
  sendOutboundEmail: mockSendOutboundEmail,
}));
vi.mock("@/lib/documents/render-pdf", () => ({
  renderQuotePdfByToken: mockRenderQuotePdf,
  renderInvoicePdfByToken: mockRenderInvoicePdf,
}));
vi.mock("@/lib/provider/provider-data", () => ({
  lookupCustomer: mockLookupCustomer,
}));
vi.mock("@/lib/provider/public-write", () => ({
  markQuoteSent: mockMarkQuoteSent,
  patchQuoteCustomerEmail: mockPatchQuoteCustomerEmail,
  markInvoiceSent: mockMarkInvoiceSent,
  recordInvoiceSendFailure: mockRecordInvoiceSendFailure,
  clearInvoiceSendFailure: mockClearInvoiceSendFailure,
  patchInvoiceCustomerEmail: mockPatchInvoiceCustomerEmail,
}));
vi.mock("@/lib/inbox/thread-cards", () => ({
  buildThreadCardMetadata: vi.fn(() => ({})),
}));
vi.mock("@/lib/inbox/receipt-delivery-idempotency", () => ({
  claimReceiptDelivery: mockClaimReceipt,
  completeReceiptDelivery: mockCompleteReceipt,
}));

const mockFileUndeliveredChargeReceipt = vi.hoisted(() => vi.fn());
vi.mock("@/lib/inbox/undelivered-charge-receipt", () => ({
  fileUndeliveredChargeReceipt: mockFileUndeliveredChargeReceipt,
}));

const mockLoadAndResolveSend = vi.hoisted(() => vi.fn());
const mockEnqueueDeferredSms = vi.hoisted(() => vi.fn());
vi.mock("@/lib/messaging/gate-customer-send", async () => {
  const actual = await vi.importActual<
    typeof import("@/lib/messaging/gate-customer-send")
  >("@/lib/messaging/gate-customer-send");
  return {
    ...actual,
    loadAndResolveSend: mockLoadAndResolveSend,
    enqueueDeferredSms: mockEnqueueDeferredSms,
  };
});

import { blooioSendWithLinkPreview } from "@/lib/delivery/sms-link-preview";
import { sendQuoteDocument } from "@/lib/inbox/send-document";

// The quote text names the business first (shared number) and
// the service, like invoices; the email opens "Hi," with no customer name.
const QUOTE = {
  id: "quote-1",
  token: "tok-q",
  status: "sent",
  customerName: "Priya Shah",
  customerEmail: "priya@example.com",
  customerPhone: "+14045550100",
  customerAddress: "1 Main St",
  totalCents: 15000,
  notes: null,
  validUntil: null,
  createdAt: new Date().toISOString(),
  providerBusinessName: "Greenline Lawn Care",
  providerPhone: "+15550001111",
  lineItems: [
    {
      name: "House wash",
      unitPriceCents: 15000,
      quantity: 1,
      unitLabel: null,
      lineTotalCents: 15000,
      type: "service",
      parentLineItemId: null,
    },
  ],
};

beforeEach(() => {
  vi.clearAllMocks();
  mockMarkQuoteSent.mockResolvedValue(QUOTE);
  mockLookupCustomer.mockResolvedValue([]);
  mockChannelEndpointFindFirst.mockResolvedValue({ address: "+15550009999" });
  mockInngestSend.mockResolvedValue(undefined);
  mockRenderQuotePdf.mockResolvedValue({ buffer: Buffer.from("pdf") });
  mockFindIdempotent.mockResolvedValue(null);
  mockSendAttachments.mockResolvedValue({ messageSid: "msg-pdf", status: "accepted" });
  mockSendOutboundEmail.mockResolvedValue({ threadId: "thread-1", status: "sent" });
  mockPreferencesFindUnique.mockResolvedValue(null);
  mockLoadAndResolveSend.mockResolvedValue({
    outcome: "send",
    reason: "allowed",
    channels: ["text", "email"],
    sendAt: new Date(),
  });
});

const smsText = () => (mockSendAttachments.mock.calls[0]![0] as { text: string }).text;
const emailBody = () =>
  (mockSendOutboundEmail.mock.calls[0]![0] as { bodyText: string }).bodyText;

describe("quote text and email", () => {
  it("texts the business, the service and the total, with no customer name", async () => {
    await sendQuoteDocument("tenant-1", "quote-1", null);

    expect(smsText()).toBe("Greenline Lawn Care sent you a quote for House wash: $150.00");
    expect(smsText()).not.toContain("Priya");
  });

  it("names two services, or the first and more, like invoices", async () => {
    const line = QUOTE.lineItems[0]!;
    mockMarkQuoteSent.mockResolvedValueOnce({
      ...QUOTE,
      lineItems: [
        line,
        { ...line, name: "Roof wash" },
        { ...line, name: "Gutter add-on", type: "addon" },
      ],
    });
    await sendQuoteDocument("tenant-1", "quote-1", null);
    expect(smsText()).toBe(
      "Greenline Lawn Care sent you a quote for House wash and Roof wash: $150.00",
    );

    vi.clearAllMocks();
    mockSendAttachments.mockResolvedValue({ messageSid: "msg-pdf", status: "accepted" });
    mockSendOutboundEmail.mockResolvedValue({ threadId: "thread-1", status: "sent" });
    mockRenderQuotePdf.mockResolvedValue({ buffer: Buffer.from("pdf") });
    mockMarkQuoteSent.mockResolvedValueOnce({
      ...QUOTE,
      lineItems: [line, { ...line, name: "Roof wash" }, { ...line, name: "Window wash" }],
    });
    await sendQuoteDocument("tenant-1", "quote-1", null);
    expect(smsText()).toBe("Greenline Lawn Care sent you a quote for House wash and more: $150.00");
  });

  it("leaves the service out when the quote names none", async () => {
    mockMarkQuoteSent.mockResolvedValueOnce({ ...QUOTE, lineItems: [] });
    await sendQuoteDocument("tenant-1", "quote-1", null);
    expect(smsText()).toBe("Greenline Lawn Care sent you a quote: $150.00");
  });

  it("sends the link after the text, as before", async () => {
    await sendQuoteDocument("tenant-1", "quote-1", null);
    expect(blooioSendWithLinkPreview).toHaveBeenCalledWith(
      expect.objectContaining({ url: "https://village.example.com/quotes/tok-q" }),
    );
  });

  it("opens the email with Hi, no customer name, and names the business", async () => {
    await sendQuoteDocument("tenant-1", "quote-1", null);

    const body = emailBody();
    expect(body.split("\n")[0]).toBe("Hi,");
    expect(body).not.toContain("Priya");
    expect(body).toContain(
      "Please find your quote from Greenline Lawn Care attached ($150.00 total).",
    );
    expect(body).toContain("View online: https://village.example.com/quotes/tok-q");
  });
});
