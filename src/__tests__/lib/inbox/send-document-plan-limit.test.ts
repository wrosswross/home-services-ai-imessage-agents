import { describe, it, expect, vi, beforeEach } from "vitest";

// The monthly limit is checked before a draft is marked sent, and a paid
// receipt never spends a credit.

const mockMarkQuoteSent = vi.hoisted(() => vi.fn());
const mockMarkInvoiceSent = vi.hoisted(() => vi.fn());
const mockClaim = vi.hoisted(() => vi.fn());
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
  markInvoiceSent: mockMarkInvoiceSent,
}));
vi.mock("@/lib/village/document-usage-client", () => ({ claimDocumentUsage: mockClaim }));
vi.mock("@/lib/inbox/thread-cards", () => ({
  buildThreadCardMetadata: vi.fn(() => ({})),
}));

import { sendInvoiceDocument, sendQuoteDocument } from "@/lib/inbox/send-document";
import { DocumentLimitReachedError } from "@/lib/inbox/document-plan-limit";

const STOP = new Error("stop after the status flip");

beforeEach(() => {
  vi.clearAllMocks();
  mockClaim.mockResolvedValue({ allowed: true });
  mockMarkQuoteSent.mockRejectedValue(STOP);
  mockMarkInvoiceSent.mockRejectedValue(STOP);
});

describe("monthly plan limit in the send path", () => {
  it("refuses a quote past the limit before it is marked sent", async () => {
    mockClaim.mockResolvedValue({
      allowed: false,
      used: 10,
      included: 10,
      resetsOn: "2026-12-01T00:00:00.000Z",
    });
    const err = await sendQuoteDocument("tenant-A", "quote-11", null).catch((e) => e);
    expect(err).toBeInstanceOf(DocumentLimitReachedError);
    expect(err).toMatchObject({ kind: "quote", documentId: "quote-11", used: 10, included: 10 });
    expect(mockMarkQuoteSent).not.toHaveBeenCalled();
  });

  it("counts the quote, then carries on with the send", async () => {
    await expect(sendQuoteDocument("tenant-A", "quote-1", null)).rejects.toBe(STOP);
    expect(mockClaim).toHaveBeenCalledWith({
      providerProfileId: "tenant-A",
      kind: "quote",
      documentId: "quote-1",
    });
    expect(mockMarkQuoteSent).toHaveBeenCalledWith("tenant-A", "quote-1");
  });

  it("refuses an invoice past the limit before it is marked sent", async () => {
    mockClaim.mockResolvedValue({ allowed: false, used: 5, included: 5, resetsOn: null });
    await expect(sendInvoiceDocument("tenant-A", "inv-6", null)).rejects.toBeInstanceOf(
      DocumentLimitReachedError,
    );
    expect(mockMarkInvoiceSent).not.toHaveBeenCalled();
  });

  it("never checks the limit for a paid receipt", async () => {
    mockClaim.mockResolvedValue({ allowed: false, used: 5, included: 5, resetsOn: null });
    await expect(
      sendInvoiceDocument("tenant-A", "inv-paid", null, { receiptTransitionId: "pay-1" }),
    ).rejects.toBe(STOP);
    expect(mockClaim).not.toHaveBeenCalled();
    expect(mockMarkInvoiceSent).toHaveBeenCalled();
  });
});
