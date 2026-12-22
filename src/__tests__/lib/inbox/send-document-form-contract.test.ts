import { beforeEach, describe, expect, it, vi } from "vitest";

const mockMarkQuoteSent = vi.hoisted(() => vi.fn());
const mockLookupCustomer = vi.hoisted(() => vi.fn());
const mockSendAttachments = vi.hoisted(() => vi.fn());
const mockSendOutboundEmail = vi.hoisted(() => vi.fn());
const mockRenderQuotePdf = vi.hoisted(() => vi.fn());
const mockFindIdempotent = vi.hoisted(() => vi.fn());
const mockRecordIdempotent = vi.hoisted(() => vi.fn());
const mockPersistReceipt = vi.hoisted(() => vi.fn());
const mockLogger = vi.hoisted(() => ({
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
  debug: vi.fn(),
}));

vi.mock("@/lib/env", () => ({ env: { APP_URL: "http://localhost:3000" } }));
vi.mock("@/lib/logger", () => ({ logger: mockLogger }));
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
vi.mock("@/lib/inngest", () => ({ inngest: { send: vi.fn().mockResolvedValue(undefined) } }));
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
    conversationId: "22222222-2222-4222-8222-222222222222",
    isGroup: false,
    fromPhoneE164: "+15550009999",
  }),
}));
vi.mock("@/lib/delivery/dispatch-idempotency", () => ({
  findIdempotentDispatch: mockFindIdempotent,
  recordIdempotentDispatch: mockRecordIdempotent,
}));
vi.mock("@/lib/delivery/sms-link-preview", () => ({
  blooioSendWithLinkPreview: vi.fn().mockResolvedValue({
    messageSid: "msg-url",
    status: "accepted",
  }),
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
  patchQuoteCustomerEmail: vi.fn(),
}));
vi.mock("@/lib/inbox/thread-cards", () => ({
  buildThreadCardMetadata: vi.fn(() => ({})),
}));
vi.mock("@/lib/inbox/persist-document-send-receipt", () => ({
  persistDocumentSendTaskReceipt: mockPersistReceipt,
}));

import { sendQuoteDocument } from "@/lib/inbox/send-document";

const QUOTE = {
  id: "quote-1",
  token: "tok-1",
  status: "sent",
  customerName: "Ada Lovelace",
  customerEmail: "ada@example.com",
  customerPhone: "+14045550100",
  customerAddress: "1 Main St",
  totalCents: 4000,
  notes: null,
  validUntil: null,
  createdAt: new Date().toISOString(),
  providerBusinessName: "Hollis Lawns",
  providerPhone: "+15550001111",
  lineItems: [
    {
      name: "Mow",
      unitPriceCents: 4000,
      quantity: 1,
      unitLabel: null,
      lineTotalCents: 4000,
    },
  ],
};

beforeEach(() => {
  vi.clearAllMocks();
  mockMarkQuoteSent.mockResolvedValue(QUOTE);
  mockLookupCustomer.mockResolvedValue([]);
  mockFindIdempotent.mockResolvedValue(null);
  mockSendAttachments.mockResolvedValue({ messageSid: "msg-pdf", status: "accepted" });
  mockSendOutboundEmail.mockResolvedValue({ threadId: "thread-1", status: "sent" });
  mockRenderQuotePdf.mockResolvedValue({
    buffer: Buffer.from("pdf"),
    data: {
      customerName: QUOTE.customerName,
      provider: { businessName: QUOTE.providerBusinessName },
    },
  });
  mockPersistReceipt.mockResolvedValue(null);
});

describe("sendQuoteDocument form contract", () => {
  it("does not attach a fabricated receipt on a standalone send", async () => {
    const result = await sendQuoteDocument("tenant-1", "quote-1", null);
    expect(result.receipt).toBeUndefined();
    expect(result.deliveries).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ channel: "sms", status: "sent" }),
        expect.objectContaining({ channel: "email", status: "sent" }),
      ]),
    );
    expect(mockPersistReceipt).not.toHaveBeenCalled();
  });

  it("returns a persisted receipt only when a task write succeeds", async () => {
    mockMarkQuoteSent.mockResolvedValueOnce({
      ...QUOTE,
      id: "44444444-4444-4444-8444-444444444444",
    });
    const { prisma } = await import("@/lib/prisma");
    vi.mocked(prisma.inboxTask.findMany).mockResolvedValueOnce([
      {
        id: "33333333-3333-4333-8333-333333333333",
        metadata: {},
        referencedConversationId: "22222222-2222-4222-8222-222222222222",
        status: "open",
      },
    ] as never);
    mockPersistReceipt.mockResolvedValue({
      recipient: "Ada Lovelace",
      channel: "sms",
      timestamp: "2026-08-29T16:00:00.000Z",
      providerActionState: "done",
      externalOutcomeState: "pending",
      deliveries: [
        { channel: "sms", status: "sent" },
        { channel: "email", status: "sent" },
      ],
    });

    const result = await sendQuoteDocument(
      "tenant-1",
      "quote-1",
      "22222222-2222-4222-8222-222222222222",
    );
    expect(result.receipt?.recipient).toBe("Ada Lovelace");
    expect(mockPersistReceipt).toHaveBeenCalledOnce();
  });

  it("sends only the selected email channel", async () => {
    const result = await sendQuoteDocument("tenant-1", "quote-1", null, {
      channels: ["email"],
    });
    expect(mockSendAttachments).not.toHaveBeenCalled();
    expect(mockSendOutboundEmail).toHaveBeenCalledOnce();
    expect(result.delivery.sms).toEqual({
      status: "skipped",
      reason: "channel not selected",
    });
    expect(result.delivery.email.status).toBe("sent");
  });

  it("keeps the canonical public link exactly once in an edited SMS", async () => {
    await sendQuoteDocument("tenant-1", "quote-1", null, {
      channels: ["sms"],
      smsBody: "Ada, quote is ready: [Quote link]. Thanks.",
    });
    const text = mockSendAttachments.mock.calls[0]?.[0]?.text as string;
    const publicUrl = text.match(/https?:\/\/\S+\/quotes\/tok-1/)?.[0];
    expect(publicUrl).toBeTruthy();
    expect(text.split(publicUrl ?? "")).toHaveLength(2);
    expect(mockSendOutboundEmail).not.toHaveBeenCalled();
    const logged = JSON.stringify(mockLogger);
    expect(logged).not.toContain("Ada, quote is ready");
  });

  it("still maps STOP to a skip when an edited body is used", async () => {
    mockSendAttachments.mockResolvedValue({
      messageSid: "",
      status: "failed",
      error: "sms_suppressed",
    });
    const result = await sendQuoteDocument("tenant-1", "quote-1", null, {
      channels: ["sms"],
      smsBody: "Ada, quote is ready.",
    });
    expect(result.delivery.sms.status).toBe("skipped");
    expect(result.deliveries.find((row) => row.channel === "sms")).toEqual({
      channel: "sms",
      status: "skipped",
      reasonCode: "sms_suppressed",
    });
  });

  it("replays a proven SMS channel without resending it", async () => {
    mockFindIdempotent.mockImplementation((_tenant: string, key: string) => {
      if (key.endsWith(":sms")) return { channel: "sms", messageId: "prior" };
      return null;
    });

    const result = await sendQuoteDocument("tenant-1", "quote-1", null, {
      channels: ["sms", "email"],
    });
    expect(mockSendAttachments).not.toHaveBeenCalled();
    expect(mockSendOutboundEmail).toHaveBeenCalledOnce();
    expect(result.delivery.sms.status).toBe("sent");
    expect(result.delivery.email.status).toBe("sent");
    expect(result.alreadySent).toBeUndefined();
  });

  it("does not resend when a legacy document-level row cannot prove the other channel", async () => {
    mockFindIdempotent.mockImplementation((_tenant: string, key: string) => {
      if (!key.includes(":sms") && !key.includes(":email")) {
        return { channel: "sms", messageId: "legacy" };
      }
      return null;
    });

    const result = await sendQuoteDocument("tenant-1", "quote-1", null);
    expect(result.alreadySent).toBe(true);
    expect(mockSendAttachments).not.toHaveBeenCalled();
    expect(mockSendOutboundEmail).not.toHaveBeenCalled();
    expect(result.delivery.email.status).toBe("unknown");
  });
});
