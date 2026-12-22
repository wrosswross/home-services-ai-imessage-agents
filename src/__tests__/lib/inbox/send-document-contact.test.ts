import { describe, it, expect, vi, beforeEach } from "vitest";

const mockMarkInvoiceSent = vi.hoisted(() => vi.fn());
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
  renderQuotePdfByToken: vi.fn(),
  renderInvoicePdfByToken: mockRenderInvoicePdf,
}));
vi.mock("@/lib/provider/provider-data", () => ({
  lookupCustomer: mockLookupCustomer,
}));
vi.mock("@/lib/provider/public-write", () => ({
  markQuoteSent: vi.fn(),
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
import { sendInvoiceDocument } from "@/lib/inbox/send-document";

const INVOICE = {
  id: "invoice-1",
  invoiceNumber: "INV-0001",
  token: "tok-inv",
  status: "sent",
  customerName: "Priya Shah",
  customerEmail: "priya@example.com",
  customerPhone: "+14045550100",
  customerAddress: "1 Main St",
  totalCents: 15000,
  notes: null,
  sentAt: new Date().toISOString(),
  paidAt: null,
  providerBusinessName: "Pro Wash",
  providerPhone: "+15550001111",
  lineItems: [
    {
      name: "Gutter clean",
      unitPriceCents: 15000,
      quantity: 1,
      unitLabel: null,
      lineTotalCents: 15000,
    },
  ],
};

beforeEach(() => {
  vi.clearAllMocks();
  mockMarkInvoiceSent.mockResolvedValue(INVOICE);
  mockLookupCustomer.mockResolvedValue([]);
  mockChannelEndpointFindFirst.mockResolvedValue({ address: "+15550009999" });
  mockInngestSend.mockResolvedValue(undefined);
  mockRenderInvoicePdf.mockResolvedValue({
    buffer: Buffer.from("pdf"),
    data: {
      invoiceNumber: INVOICE.invoiceNumber,
      customerName: INVOICE.customerName,
      provider: { businessName: INVOICE.providerBusinessName },
    },
  });
  mockFindIdempotent.mockResolvedValue(null);
  mockSendAttachments.mockResolvedValue({
    messageSid: "msg-pdf",
    status: "accepted",
  });
  mockSendOutboundEmail.mockResolvedValue({
    threadId: "thread-1",
    status: "sent",
  });
  mockPreferencesFindUnique.mockResolvedValue(null);
  mockClaimReceipt.mockResolvedValue({
    claimed: true,
    id: "receipt-delivery-1",
  });
  mockCompleteReceipt.mockResolvedValue(undefined);
  mockLoadAndResolveSend.mockResolvedValue({
    outcome: "send",
    reason: "allowed",
    channels: ["text", "email"],
    sendAt: new Date(),
  });
});

describe("sendInvoiceDocument contact harden", () => {
  it("blocks send when markInvoiceSent reports no reachable channel", async () => {
    mockMarkInvoiceSent.mockRejectedValueOnce(
      new Error(
        "FAILED: Cannot send invoice — no customer email or phone on file. " +
          "Add a reachable contact before Approve & Send.",
      ),
    );

    await expect(
      sendInvoiceDocument("tenant-1", "invoice-1", null),
    ).rejects.toThrow(/FAILED:.*no customer email or phone/i);
    expect(mockSendOutboundEmail).not.toHaveBeenCalled();
    expect(mockSendAttachments).not.toHaveBeenCalled();
  });

  it("uses stored invoice email (not name lookup) for delivery", async () => {
    mockLookupCustomer.mockResolvedValue([
      {
        firstName: "Wrong",
        lastName: "Person",
        email: "wrong@example.com",
        phone: null,
        source: "crm",
      },
    ]);

    await sendInvoiceDocument("tenant-1", "invoice-1", null);

    expect(mockSendOutboundEmail).toHaveBeenCalledWith(
      expect.objectContaining({ toEmail: "priya@example.com" }),
    );
    // Stored email present → lookupCustomer should not be needed for email resolve.
    expect(mockLookupCustomer).not.toHaveBeenCalled();
  });

  // Invoice and receipt emails open with a thank-you, no name.
  const firstLine = () =>
    (mockSendOutboundEmail.mock.calls[0]![0] as { bodyText: string }).bodyText.split("\n")[0];

  it("opens the invoice email by thanking the customer for choosing the business", async () => {
    await sendInvoiceDocument("tenant-1", "invoice-1", null);

    expect(firstLine()).toBe(
      "Thank you for choosing Pro Wash. Here's your invoice for Gutter clean.",
    );
    expect(
      (mockSendOutboundEmail.mock.calls[0]![0] as { bodyText: string }).bodyText,
    ).toContain("Please find invoice INV-0001 attached ($150.00 total).");
  });

  it("names the plan in the invoice email for a plan visit", async () => {
    mockMarkInvoiceSent.mockResolvedValueOnce({ ...INVOICE, planTitle: "Mowing every 2 weeks" });

    await sendInvoiceDocument("tenant-1", "invoice-1", null);

    expect(firstLine()).toBe(
      "Thank you for choosing Pro Wash. Here's your invoice for Mowing every 2 weeks.",
    );
  });

  it("opens a receipt email with the thank-you and the payment, tip included", async () => {
    mockMarkInvoiceSent.mockResolvedValueOnce({
      ...INVOICE,
      status: "paid",
      paidAt: "2026-08-24T14:00:00.000Z",
      tipCents: 2000,
    });

    await sendInvoiceDocument("tenant-1", "invoice-1", null, { receiptTransitionId: "paid-v1" });

    expect(firstLine()).toBe(
      "Thank you. We received your payment of $170.00 for Gutter clean.",
    );
    const email = mockSendOutboundEmail.mock.calls[0]![0] as { bodyText: string; subject: string };
    const body = email.bodyText;
    // Subject: what was paid, tip included, with cents like the body; no customer name.
    expect(email.subject).toBe("Receipt from Pro Wash for $170.00");
    expect(body).not.toContain("Priya");
    // The tip shows next to the total; without one the line is unchanged.
    expect(body).toContain("Your receipt INV-0001 is attached ($150.00 plus a $20.00 tip).");
    // The opening is the only thank-you; no second one as a closing.
    expect(body.match(/thank/gi)).toHaveLength(1);
    expect(body).not.toContain("Thank you for your business");
    // The text opens the same way, from the business (shared number), with no
    // name, and the link follows.
    expect(mockSendAttachments).toHaveBeenCalledWith(
      expect.objectContaining({
        text: "Thank you from Pro Wash. We received your payment of $170.00 for Gutter clean.",
      }),
    );
  });

  it("texts an invoice like its email, naming two services and no customer", async () => {
    mockMarkInvoiceSent.mockResolvedValueOnce({
      ...INVOICE,
      lineItems: [
        { ...INVOICE.lineItems[0], name: "House wash", type: "service" },
        { ...INVOICE.lineItems[0], name: "Roof wash", type: "service" },
        { ...INVOICE.lineItems[0], name: "Loyalty credit", type: "credit" },
      ],
    });

    await sendInvoiceDocument("tenant-1", "invoice-1", null);

    expect(mockSendAttachments).toHaveBeenCalledWith(
      expect.objectContaining({
        text: "Thank you for choosing Pro Wash. Here's your invoice for House wash and Roof wash:",
      }),
    );
    expect(firstLine()).toBe(
      "Thank you for choosing Pro Wash. Here's your invoice for House wash and Roof wash.",
    );
    const { subject } = mockSendOutboundEmail.mock.calls[0]![0] as { subject: string };
    expect(subject).toBe("Invoice from Pro Wash for $150.00");
  });

  it("keeps the receipt amount line as it was without a tip", async () => {
    mockMarkInvoiceSent.mockResolvedValueOnce({
      ...INVOICE,
      status: "paid",
      paidAt: "2026-08-24T14:00:00.000Z",
      tipCents: 0,
    });

    await sendInvoiceDocument("tenant-1", "invoice-1", null, { receiptTransitionId: "paid-v1" });

    const body = (mockSendOutboundEmail.mock.calls[0]![0] as { bodyText: string }).bodyText;
    expect(body).toContain("Your receipt INV-0001 is attached ($150.00 total).");
    expect(body).not.toContain("tip");
  });

  it("delivers a paid receipt with transition-specific idempotency", async () => {
    mockMarkInvoiceSent.mockResolvedValueOnce({
      ...INVOICE,
      status: "paid",
      paidAt: "2026-08-24T14:00:00.000Z",
    });

    const result = await sendInvoiceDocument("tenant-1", "invoice-1", null);

    expect(mockClaimReceipt).toHaveBeenCalledWith({
      tenantId: "tenant-1",
      invoiceId: "invoice-1",
      paymentTransitionId: "paid-v1",
    });
    expect(mockSendOutboundEmail).toHaveBeenCalledWith(
      expect.objectContaining({ trigger: "receipt_delivery" }),
    );
    expect(mockSendAttachments).toHaveBeenCalledOnce();
    expect(mockCompleteReceipt).toHaveBeenCalledWith(
      "receipt-delivery-1",
      expect.objectContaining({
        sms: expect.objectContaining({ status: "sent" }),
        email: expect.objectContaining({ status: "sent" }),
      }),
    );
    expect(mockPatchInvoiceCustomerEmail).not.toHaveBeenCalled();
    expect(mockClearInvoiceSendFailure).not.toHaveBeenCalled();
    expect(mockRecordInvoiceSendFailure).not.toHaveBeenCalled();
    expect(result.delivery.sms.status).toBe("sent");
  });

  it("an autopay receipt is the one text: it names the card and keeps the turn-off link", async () => {
    mockMarkInvoiceSent.mockResolvedValueOnce({
      ...INVOICE,
      status: "paid",
      paidAt: "2026-08-24T14:00:00.000Z",
    });

    const result = await sendInvoiceDocument("tenant-1", "invoice-1", null, {
      receiptTransitionId: "paid-v1",
      autopayOffUrl: "https://village.example.com/autopay-off/a.b",
      autopayCardLast4: "4242",
    });

    expect(mockSendAttachments).toHaveBeenCalledOnce();
    const { text } = mockSendAttachments.mock.calls[0]![0] as { text: string };
    expect(text).toBe(
      "Pro Wash charged $150.00 to your card ending in 4242 for Gutter clean. Thank you. " +
        "To turn off automatic payments: https://village.example.com/autopay-off/a.b",
    );
    expect(firstLine()).toBe("Thank you. We received your payment of $150.00 for Gutter clean.");
    expect(mockSendOutboundEmail).toHaveBeenCalledWith(
      expect.objectContaining({
        trigger: "receipt_delivery",
        bodyText: expect.stringContaining(
          "To turn off automatic payments: https://village.example.com/autopay-off/a.b",
        ),
      }),
    );
    expect(result.delivery.sms.status).toBe("sent");
    expect(result.delivery.email.status).toBe("sent");
  });

  // The autopay receipt says exactly what the card was charged. A cash
  // tip logged on the side was never on the card, so it stays out of the
  // text, the opening and the subject.
  it("an autopay receipt says the charged amount, never a cash tip recorded separately", async () => {
    mockMarkInvoiceSent.mockResolvedValueOnce({
      ...INVOICE,
      status: "paid",
      paidAt: "2026-08-24T14:00:00.000Z",
      tipCents: 2000,
    });

    await sendInvoiceDocument("tenant-1", "invoice-1", null, {
      receiptTransitionId: "paid-v1",
      autopayOffUrl: "https://village.example.com/autopay-off/a.b",
      autopayCardLast4: "4242",
      autopayChargedCents: 15000,
    });

    const { text } = mockSendAttachments.mock.calls[0]![0] as { text: string };
    expect(text).toBe(
      "Pro Wash charged $150.00 to your card ending in 4242 for Gutter clean. Thank you. " +
        "To turn off automatic payments: https://village.example.com/autopay-off/a.b",
    );
    expect(firstLine()).toBe("Thank you. We received your payment of $150.00 for Gutter clean.");
    const email = mockSendOutboundEmail.mock.calls[0]![0] as { subject: string; bodyText: string };
    expect(email.subject).toBe("Receipt from Pro Wash for $150.00");
    // The attached-receipt line says what the card was charged, never the cash tip.
    expect(email.bodyText).toContain(
      "Your receipt INV-0001 is attached ($150.00 charged to your card).",
    );
    expect(email.bodyText).not.toContain("tip");
    expect(email.bodyText).not.toContain("$20.00");
  });

  it("an autopay receipt uses the PaymentIntent amount Village sends", async () => {
    mockMarkInvoiceSent.mockResolvedValueOnce({
      ...INVOICE,
      status: "paid",
      paidAt: "2026-08-24T14:00:00.000Z",
    });

    await sendInvoiceDocument("tenant-1", "invoice-1", null, {
      receiptTransitionId: "paid-v1",
      autopayOffUrl: "https://village.example.com/autopay-off/a.b",
      autopayCardLast4: "4242",
      autopayChargedCents: 16238,
    });

    const { text } = mockSendAttachments.mock.calls[0]![0] as { text: string };
    expect(text.startsWith("Pro Wash charged $162.38 to your card ending in 4242")).toBe(true);
    expect(firstLine()).toBe("Thank you. We received your payment of $162.38 for Gutter clean.");
    const email = mockSendOutboundEmail.mock.calls[0]![0] as { subject: string; bodyText: string };
    expect(email.subject).toBe("Receipt from Pro Wash for $162.38");
    expect(email.bodyText).toContain(
      "Your receipt INV-0001 is attached ($162.38 charged to your card).",
    );
  });

  it("a receipt held for quiet hours carries the page link once, before the turn-off line", async () => {
    mockEnqueueDeferredSms.mockResolvedValueOnce({ queueItemId: "q-1" });
    mockLoadAndResolveSend.mockResolvedValue({
      outcome: "defer",
      reason: "quiet_hours_deferred",
      channels: ["text", "email"],
      sendAt: new Date("2026-08-25T13:00:00.000Z"),
    });
    mockMarkInvoiceSent.mockResolvedValueOnce({
      ...INVOICE,
      status: "paid",
      paidAt: "2026-08-24T14:00:00.000Z",
      tipCents: 2000,
    });

    const result = await sendInvoiceDocument("tenant-1", "invoice-1", null, {
      receiptTransitionId: "paid-v1",
      autopayOffUrl: "https://village.example.com/autopay-off/a.b",
      autopayCardLast4: "4242",
    });

    expect(result.delivery.sms.status).toBe("queued");
    // Nothing goes out now: no PDF text and no separate link message.
    expect(mockSendAttachments).not.toHaveBeenCalled();
    expect(blooioSendWithLinkPreview).not.toHaveBeenCalled();
    const { body } = mockEnqueueDeferredSms.mock.calls[0]![0] as { body: string };
    const pageUrl = "/invoices/tok-inv";
    expect(body.split(pageUrl)).toHaveLength(2);
    expect(body).toMatch(
      /^Pro Wash charged \$150\.00 to your card ending in 4242 for Gutter clean\. Thank you\.\nhttps?:\/\/\S+\/invoices\/tok-inv\nTo turn off automatic payments: https:\/\/village\.example\.com\/autopay-off\/a\.b$/,
    );
  });

  // Nov 29 pilot customer: an email and no phone. The charge's one message,
  // the receipt, goes by email with the card and the turn-off link.
  it("an autopay receipt for a customer with no phone goes by email", async () => {
    mockMarkInvoiceSent.mockResolvedValueOnce({
      ...INVOICE,
      status: "paid",
      paidAt: "2026-11-29T14:40:00.000Z",
      customerPhone: null,
    });
    mockLoadAndResolveSend.mockResolvedValueOnce({
      outcome: "send",
      reason: "allowed",
      channels: ["email"],
      sendAt: new Date(),
    });

    const result = await sendInvoiceDocument("tenant-1", "invoice-1", null, {
      receiptTransitionId: "paid-v1",
      autopayOffUrl: "https://village.example.com/autopay-off/a.b",
      autopayCardLast4: "4242",
    });

    expect(mockLoadAndResolveSend).toHaveBeenCalledWith(
      expect.objectContaining({
        messageType: "receiptDelivery",
        paymentRequired: true,
        customer: { phone: null, email: "priya@example.com" },
      }),
    );
    expect(mockSendAttachments).not.toHaveBeenCalled();
    expect(mockSendOutboundEmail).toHaveBeenCalledWith(
      expect.objectContaining({
        toEmail: "priya@example.com",
        trigger: "receipt_delivery",
        paymentRequired: true,
        bodyText: expect.stringContaining(
          "To turn off automatic payments: https://village.example.com/autopay-off/a.b",
        ),
      }),
    );
    expect(result.delivery.email.status).toBe("sent");
    expect(mockFileUndeliveredChargeReceipt).not.toHaveBeenCalled();
  });

  it("an autopay receipt still goes out when the owner switched payment receipts off", async () => {
    mockMarkInvoiceSent.mockResolvedValueOnce({
      ...INVOICE,
      status: "paid",
      paidAt: "2026-08-24T14:00:00.000Z",
    });
    // Receipts off: the gate blocks unless the send is a charge's receipt.
    mockLoadAndResolveSend.mockImplementation(async (input: { paymentRequired?: boolean }) =>
      input.paymentRequired
        ? { outcome: "send", reason: "allowed", channels: ["text", "email"], sendAt: new Date() }
        : {
            outcome: "block",
            reason: "message_off",
            detail: "Receipt delivery is turned off.",
            channels: [],
          },
    );

    const result = await sendInvoiceDocument("tenant-1", "invoice-1", null, {
      receiptTransitionId: "paid-v1",
      autopayOffUrl: "https://village.example.com/autopay-off/a.b",
      autopayCardLast4: "4242",
    });

    expect(mockLoadAndResolveSend).toHaveBeenCalledWith(
      expect.objectContaining({ messageType: "receiptDelivery", paymentRequired: true }),
    );
    expect(mockSendAttachments).toHaveBeenCalledOnce();
    expect(mockSendOutboundEmail).toHaveBeenCalledWith(
      expect.objectContaining({ trigger: "receipt_delivery", paymentRequired: true }),
    );
    expect(result.delivery.sms.status).toBe("sent");
    expect(result.delivery.email.status).toBe("sent");
  });

  it("an autopay receipt that reached nobody files a Needs You item for the owner", async () => {
    mockMarkInvoiceSent.mockResolvedValueOnce({
      ...INVOICE,
      status: "paid",
      paidAt: "2026-08-24T14:00:00.000Z",
    });
    // The customer opted out of texts and has no usable email.
    mockLoadAndResolveSend.mockResolvedValue({
      outcome: "block",
      reason: "suppressed",
      detail: "The customer opted out.",
      channels: [],
    });

    const result = await sendInvoiceDocument("tenant-1", "invoice-1", null, {
      receiptTransitionId: "paid-v1",
      autopayOffUrl: "https://village.example.com/autopay-off/a.b",
      autopayCardLast4: "4242",
      autopayChargedCents: 16238,
    });

    expect(result.delivery.sms.status).toBe("skipped");
    expect(result.delivery.email.status).toBe("skipped");
    expect(mockFileUndeliveredChargeReceipt).toHaveBeenCalledWith(
      expect.objectContaining({
        tenantId: "tenant-1",
        invoiceId: INVOICE.id,
        invoiceNumber: INVOICE.invoiceNumber,
        customerName: INVOICE.customerName,
        // The owner's item says what the card was charged, like the receipt.
        formattedTotal: "$162.38",
      }),
    );
  });

  it("a pay-link receipt that reached nobody files nothing", async () => {
    mockMarkInvoiceSent.mockResolvedValueOnce({
      ...INVOICE,
      status: "paid",
      paidAt: "2026-08-24T14:00:00.000Z",
    });
    mockLoadAndResolveSend.mockResolvedValue({
      outcome: "block",
      reason: "message_off",
      detail: "Receipt delivery is turned off.",
      channels: [],
    });
    await sendInvoiceDocument("tenant-1", "invoice-1", null, { receiptTransitionId: "paid-v1" });
    expect(mockFileUndeliveredChargeReceipt).not.toHaveBeenCalled();
  });

  it("a pay-link receipt still follows the owner's receipts setting", async () => {
    mockMarkInvoiceSent.mockResolvedValueOnce({
      ...INVOICE,
      status: "paid",
      paidAt: "2026-08-24T14:00:00.000Z",
    });
    mockLoadAndResolveSend.mockResolvedValueOnce({
      outcome: "block",
      reason: "message_off",
      detail: "Receipt delivery is turned off.",
      channels: [],
    });
    await sendInvoiceDocument("tenant-1", "invoice-1", null, { receiptTransitionId: "paid-v1" });
    expect(mockLoadAndResolveSend.mock.calls[0]![0]).not.toHaveProperty("paymentRequired");
    expect(mockSendAttachments).not.toHaveBeenCalled();
  });

  it("records both channels skipped when receipt delivery is disabled", async () => {
    mockMarkInvoiceSent.mockResolvedValueOnce({
      ...INVOICE,
      status: "paid",
      paidAt: "2026-08-24T14:00:00.000Z",
    });
    mockLoadAndResolveSend.mockResolvedValueOnce({
      outcome: "block",
      reason: "message_off",
      detail: "Receipt delivery is turned off.",
      channels: [],
    });

    const result = await sendInvoiceDocument("tenant-1", "invoice-1", null, {
      receiptTransitionId: "2026-08-24T14:00:00.000Z",
    });

    expect(result.delivery).toMatchObject({
      sms: { status: "skipped", reason: "Receipt delivery is turned off." },
      email: { status: "skipped", reason: "Receipt delivery is turned off." },
    });
    expect(mockSendOutboundEmail).not.toHaveBeenCalled();
    expect(mockSendAttachments).not.toHaveBeenCalled();
    expect(mockCompleteReceipt).toHaveBeenCalledOnce();
    expect(mockRecordInvoiceSendFailure).not.toHaveBeenCalled();
  });

  it("does not deliver a receipt while proactive messages are paused", async () => {
    mockMarkInvoiceSent.mockResolvedValueOnce({
      ...INVOICE,
      status: "paid",
      paidAt: "2026-08-24T14:00:00.000Z",
    });
    mockLoadAndResolveSend.mockResolvedValueOnce({
      outcome: "block",
      reason: "messaging_off",
      detail: "Proactive messaging is turned off.",
      channels: [],
    });

    const result = await sendInvoiceDocument("tenant-1", "invoice-1", null, {
      receiptTransitionId: "2026-08-24T14:00:00.000Z",
    });

    expect(result.delivery).toMatchObject({
      sms: {
        status: "skipped",
        reason: "Proactive messaging is turned off.",
      },
      email: {
        status: "skipped",
        reason: "Proactive messaging is turned off.",
      },
    });
    expect(mockSendOutboundEmail).not.toHaveBeenCalled();
    expect(mockSendAttachments).not.toHaveBeenCalled();
    expect(mockRecordInvoiceSendFailure).not.toHaveBeenCalled();
  });

  it("does not redeliver a previously claimed payment transition", async () => {
    mockMarkInvoiceSent.mockResolvedValueOnce({
      ...INVOICE,
      status: "paid",
      paidAt: "2026-08-24T14:00:00.000Z",
    });
    mockClaimReceipt.mockResolvedValueOnce({
      claimed: false,
      completed: true,
      delivery: {
        sms: { status: "sent" },
        email: { status: "sent" },
        smsThread: null,
      },
    });

    const result = await sendInvoiceDocument("tenant-1", "invoice-1", null, {
      receiptTransitionId: "2026-08-24T14:00:00.000Z",
    });

    expect(result.alreadySent).toBe(true);
    expect(mockSendOutboundEmail).not.toHaveBeenCalled();
    expect(mockSendAttachments).not.toHaveBeenCalled();
    expect(mockCompleteReceipt).not.toHaveBeenCalled();
  });
});
