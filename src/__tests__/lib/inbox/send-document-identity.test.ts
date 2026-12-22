import { describe, it, expect, vi, beforeEach } from "vitest";

const mockMarkQuoteSent = vi.hoisted(() => vi.fn());
const mockMarkInvoiceSent = vi.hoisted(() => vi.fn());
const mockLookupCustomer = vi.hoisted(() => vi.fn());
const mockSendAttachments = vi.hoisted(() => vi.fn());
const mockMessageCreate = vi.hoisted(() => vi.fn());
const mockTaskFindMany = vi.hoisted(() => vi.fn());
const mockTaskUpdate = vi.hoisted(() => vi.fn());
const mockFindIdempotent = vi.hoisted(() => vi.fn());
const mockRecordIdempotent = vi.hoisted(() => vi.fn());
const mockResolveSmsTarget = vi.hoisted(() => vi.fn());
const mockConversationEventCreate = vi.hoisted(() => vi.fn());

vi.mock("@/lib/env", () => ({ env: { APP_URL: "http://localhost:3000" } }));
vi.mock("@/lib/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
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
vi.mock("@/lib/prisma", () => ({
  prisma: {
    conversation: { findFirst: vi.fn(), findMany: vi.fn().mockResolvedValue([]) },
    conversationEvent: { create: mockConversationEventCreate },
    message: { create: mockMessageCreate },
    transportLedger: { create: vi.fn() },
    inboxTask: {
      findMany: mockTaskFindMany,
      findFirst: vi.fn().mockResolvedValue({ metadata: {} }),
      update: mockTaskUpdate,
    },
  },
}));
vi.mock("@/lib/inngest", () => ({ inngest: { send: vi.fn().mockResolvedValue(undefined) } }));
vi.mock("@/lib/channels/blooio/adapter", () => ({
  blooioAdapter: {
    sendAttachments: mockSendAttachments,
    send: vi.fn(),
    sendMedia: vi.fn(),
  },
}));
vi.mock("@/lib/delivery/customer-provider-group", () => ({
  resolveCustomerCoordinationSmsTarget: mockResolveSmsTarget,
}));
vi.mock("@/lib/delivery/dispatch-idempotency", () => ({
  findIdempotentDispatch: mockFindIdempotent,
  recordIdempotentDispatch: mockRecordIdempotent,
}));
vi.mock("@/lib/delivery/sms-link-preview", () => ({
  blooioSendWithLinkPreview: vi.fn().mockResolvedValue({ messageSid: "msg-url", status: "accepted" }),
}));
vi.mock("@/lib/channels/agentmail/outbound", () => ({
  sendOutboundEmail: vi.fn().mockResolvedValue({ status: "skipped" }),
}));
vi.mock("@/lib/documents/render-pdf", () => ({
  renderQuotePdfByToken: vi.fn(),
  renderInvoicePdfByToken: vi.fn(),
}));
vi.mock("@/lib/provider/provider-data", () => ({ lookupCustomer: mockLookupCustomer }));
vi.mock("@/lib/provider/public-write", () => ({
  markQuoteSent: mockMarkQuoteSent,
  markInvoiceSent: mockMarkInvoiceSent,
  clearInvoiceSendFailure: vi.fn(),
  recordInvoiceSendFailure: vi.fn(),
}));
vi.mock("@/lib/inbox/thread-cards", () => ({
  buildThreadCardMetadata: vi.fn(() => ({})),
}));

import { sendInvoiceDocument, sendQuoteDocument } from "@/lib/inbox/send-document";

const CONV = "22222222-2222-4222-8222-222222222222";
const HOMEOWNER_CONV = "66666666-6666-4666-8666-666666666666";
const GROUP_CONV = "77777777-7777-4777-8777-777777777777";
const TASK = "33333333-3333-4333-8333-333333333333";
const QUOTE = "44444444-4444-4444-8444-444444444444";
const INVOICE = "55555555-5555-4555-8555-555555555555";

const QUOTE_DOC = {
  id: QUOTE,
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

const INVOICE_DOC = {
  id: INVOICE,
  invoiceNumber: "INV-0001",
  token: "tok-inv",
  status: "sent",
  customerName: "Priya Shah",
  customerEmail: null,
  customerPhone: "+14045550100",
  customerAddress: "1 Main St",
  totalCents: 15000,
  notes: null,
  sentAt: new Date().toISOString(),
  paidAt: null,
  providerBusinessName: "Pro Wash",
  providerPhone: "+15550001111",
  lineItems: [{ name: "Gutter clean", unitPriceCents: 15000, quantity: 1, unitLabel: null, lineTotalCents: 15000 }],
};

beforeEach(() => {
  vi.clearAllMocks();
  mockMarkQuoteSent.mockResolvedValue(QUOTE_DOC);
  mockMarkInvoiceSent.mockResolvedValue(INVOICE_DOC);
  mockLookupCustomer.mockResolvedValue([]);
  mockFindIdempotent.mockResolvedValue(null);
  mockSendAttachments.mockResolvedValue({ messageSid: "msg-pdf", status: "accepted" });
  mockResolveSmsTarget.mockResolvedValue({
    chatId: "+14045550100",
    conversationId: CONV,
    isGroup: false,
    fromPhoneE164: "+15550009999",
  });
  mockMessageCreate.mockResolvedValue({ id: "msg-row" });
  mockTaskFindMany.mockResolvedValue([]);
  mockTaskUpdate.mockResolvedValue({ id: TASK });
});

describe("send-document outbound identity", () => {
  it("persists quote entity and taskId on the outbound SMS toolCalls", async () => {
    mockTaskFindMany
      .mockResolvedValueOnce([
        {
          id: TASK,
          metadata: {},
          referencedConversationId: CONV,
          status: "awaiting_outcome",
        },
      ])
      .mockResolvedValueOnce([]);

    await sendQuoteDocument("11111111-1111-4111-8111-111111111111", QUOTE, CONV);

    expect(mockMessageCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          conversationId: CONV,
          blooioMessageSid: "msg-pdf",
          toolCalls: [
            {
              name: "send_quote",
              input: {
                entityKind: "quote",
                entityId: QUOTE,
                taskId: TASK,
              },
            },
          ],
        }),
      }),
    );
    expect(mockTaskUpdate).toHaveBeenCalledWith({
      where: { id: TASK },
      data: expect.objectContaining({
        metadata: expect.objectContaining({
          entityKind: "quote",
          entityId: QUOTE,
          quoteId: QUOTE,
        }),
      }),
    });
  });

  it("persists invoice entity identity even when no taskId is known", async () => {
    mockTaskFindMany.mockResolvedValue([]);

    await sendInvoiceDocument("11111111-1111-4111-8111-111111111111", INVOICE, CONV);

    expect(mockMessageCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          toolCalls: [
            {
              name: "send_invoice",
              input: {
                entityKind: "invoice",
                entityId: INVOICE,
              },
            },
          ],
        }),
      }),
    );
  });

  it("uses the quote SMS delivery group for audit, event, and idempotency", async () => {
    mockResolveSmsTarget.mockResolvedValue({
      chatId: "group-quote",
      conversationId: GROUP_CONV,
      isGroup: true,
      fromPhoneE164: "+15550009999",
    });

    await sendQuoteDocument(
      "11111111-1111-4111-8111-111111111111",
      QUOTE,
      HOMEOWNER_CONV,
    );

    expect(mockMessageCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ conversationId: GROUP_CONV }),
      }),
    );
    expect(mockConversationEventCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ conversationId: GROUP_CONV }),
      }),
    );
    expect(mockRecordIdempotent).toHaveBeenCalledWith(
      expect.objectContaining({ conversationId: GROUP_CONV }),
    );
  });

  it("uses the invoice SMS delivery group for audit, event, and idempotency", async () => {
    mockResolveSmsTarget.mockResolvedValue({
      chatId: "group-invoice",
      conversationId: GROUP_CONV,
      isGroup: true,
      fromPhoneE164: "+15550009999",
    });

    await sendInvoiceDocument(
      "11111111-1111-4111-8111-111111111111",
      INVOICE,
      HOMEOWNER_CONV,
    );

    expect(mockMessageCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ conversationId: GROUP_CONV }),
      }),
    );
    expect(mockConversationEventCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ conversationId: GROUP_CONV }),
      }),
    );
    expect(mockRecordIdempotent).toHaveBeenCalledWith(
      expect.objectContaining({ conversationId: GROUP_CONV }),
    );
  });
});
