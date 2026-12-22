import { describe, it, expect, vi, beforeEach } from "vitest";

// Suppression is enforced inside blooioAdapter. This file checks
// that send-document maps adapter sms_suppressed failures to a skip.

const mockMarkQuoteSent = vi.hoisted(() => vi.fn());
const mockLookupCustomer = vi.hoisted(() => vi.fn());
const mockSendAttachments = vi.hoisted(() => vi.fn());
const mockSendOutboundEmail = vi.hoisted(() => vi.fn());
const mockRenderQuotePdf = vi.hoisted(() => vi.fn());
const mockChannelEndpointFindFirst = vi.hoisted(() => vi.fn());
const mockInngestSend = vi.hoisted(() => vi.fn());
const mockFindIdempotent = vi.hoisted(() => vi.fn());
const mockRecordIdempotent = vi.hoisted(() => vi.fn());

vi.mock("@/lib/env", () => ({ env: { APP_URL: "http://localhost:3000" } }));
vi.mock("@/lib/inbox/receipt-delivery-idempotency", () => ({
  claimReceiptDelivery: vi.fn(),
  completeReceiptDelivery: vi.fn(),
}));

vi.mock("@/lib/messaging/gate-customer-send", async () => {
  const actual = await vi.importActual<
    typeof import("@/lib/messaging/gate-customer-send")
  >("@/lib/messaging/gate-customer-send");
  return {
    ...actual,
    loadAndResolveSend: vi.fn().mockResolvedValue({
      outcome: "send",
      reason: "allowed",
      channels: ["text", "email"],
      sendAt: new Date(),
    }),
  };
});
vi.mock("@/lib/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock("@/lib/prisma", () => ({
  prisma: {
    channelEndpoint: { findFirst: mockChannelEndpointFindFirst },
    conversation: { findFirst: vi.fn(), findMany: vi.fn().mockResolvedValue([]) },
    conversationEvent: { create: vi.fn() },
    message: { create: vi.fn().mockResolvedValue({ id: "msg-row" }) },
    transportLedger: { create: vi.fn() },
    inboxTask: {
      findMany: vi.fn().mockResolvedValue([]),
      findFirst: vi.fn().mockResolvedValue(null),
      update: vi.fn(),
    },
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
  recordIdempotentDispatch: mockRecordIdempotent,
}));
vi.mock("@/lib/delivery/sms-link-preview", () => ({
  blooioSendWithLinkPreview: vi.fn().mockResolvedValue({ messageSid: "msg-url", status: "accepted" }),
}));
vi.mock("@/lib/channels/agentmail/outbound", () => ({
  sendOutboundEmail: mockSendOutboundEmail,
}));
vi.mock("@/lib/documents/render-pdf", () => ({
  renderQuotePdfByToken: mockRenderQuotePdf,
  renderInvoicePdfByToken: vi.fn(),
}));
vi.mock("@/lib/provider/provider-data", () => ({ lookupCustomer: mockLookupCustomer }));
vi.mock("@/lib/provider/public-write", () => ({
  markQuoteSent: mockMarkQuoteSent,
  markInvoiceSent: vi.fn(),
}));
vi.mock("@/lib/inbox/thread-cards", () => ({
  buildThreadCardMetadata: vi.fn(() => ({})),
}));

import { sendQuoteDocument } from "@/lib/inbox/send-document";

const QUOTE = {
  id: "quote-1",
  token: "tok-1",
  status: "sent",
  customerName: "Karen Smith",
  customerEmail: null,
  customerPhone: "+14045550100",
  customerAddress: "1 Main St",
  totalCents: 29900,
  notes: null,
  validUntil: null,
  createdAt: new Date().toISOString(),
  providerBusinessName: "Pro Wash",
  providerPhone: "+15550001111",
  lineItems: [{ name: "House wash", unitPriceCents: 29900, quantity: 1, unitLabel: null, lineTotalCents: 29900 }],
};

beforeEach(() => {
  vi.clearAllMocks();
  mockMarkQuoteSent.mockResolvedValue(QUOTE);
  mockLookupCustomer.mockResolvedValue([]);
  mockChannelEndpointFindFirst.mockResolvedValue({ address: "+15550009999" });
  mockInngestSend.mockResolvedValue(undefined);
  mockFindIdempotent.mockResolvedValue(null);
  mockSendAttachments.mockResolvedValue({ messageSid: "msg-pdf", status: "accepted" });
  mockRenderQuotePdf.mockResolvedValue({
    buffer: Buffer.from("pdf"),
    data: {
      customerName: QUOTE.customerName,
      provider: { businessName: QUOTE.providerBusinessName },
    },
  });
});

describe("sendQuoteDocument SMS suppression", () => {
  it("sends the PDF attachment when the adapter accepts", async () => {
    await sendQuoteDocument("tenant-1", "quote-1", null);

    expect(mockSendAttachments).toHaveBeenCalledOnce();
    expect(mockSendAttachments).toHaveBeenCalledWith(
      expect.objectContaining({
        toPhoneE164: "+14045550100",
        attachmentUrls: expect.arrayContaining([expect.stringContaining("tok-1")]),
      }),
    );
  });

  it("skips when the adapter reports sms_suppressed", async () => {
    mockSendAttachments.mockResolvedValue({
      messageSid: "",
      status: "failed",
      error: "sms_suppressed",
    });

    const result = await sendQuoteDocument("tenant-1", "quote-1", null);

    expect(mockSendAttachments).toHaveBeenCalledOnce();
    expect(result.delivery.sms.status).toBe("skipped");
  });

  it("does not re-deliver when an idempotent send already exists", async () => {
    mockFindIdempotent.mockResolvedValue({ channel: "sms", messageId: "prior" });

    const result = await sendQuoteDocument("tenant-1", "quote-1", null);

    expect(result.alreadySent).toBe(true);
    expect(mockSendAttachments).not.toHaveBeenCalled();
  });
});
