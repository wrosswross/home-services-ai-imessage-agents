import { describe, it, expect, vi, beforeEach } from "vitest";

const mockCreateQuoteDraft = vi.hoisted(() => vi.fn());
const mockLookupCustomerFromCrm = vi.hoisted(() => vi.fn());
const mockFindExistingCustomerProfileId = vi.hoisted(() => vi.fn());
const mockConversationEventCreate = vi.hoisted(() => vi.fn());

vi.mock("@/lib/village/records-client", () => ({
  upsertQuote: mockCreateQuoteDraft,
  recordsIdempotencyKey: vi.fn(() => "key-1"),
  recordsEditKey: vi.fn(() => "key-1"),
}));
vi.mock("@/lib/provider/provider-data", () => ({
  lookupCustomerFromCrm: mockLookupCustomerFromCrm,
  findExistingCustomerProfileId: mockFindExistingCustomerProfileId,
}));
vi.mock("@/lib/prisma", () => ({
  prisma: {
    actor: { findUnique: vi.fn().mockResolvedValue({ phoneE164: "+14041000006" }) },
    conversationEvent: { create: mockConversationEventCreate },
  },
}));
vi.mock("@/lib/delivery/sms-link-preview", () => ({
  blooioSendWithLinkPreview: vi.fn().mockResolvedValue({ messageSid: "msg-preview", status: "accepted" }),
}));
vi.mock("@/lib/delivery/sms-sender", () => ({
  getSmsSenderAddress: vi.fn().mockResolvedValue("+14041000005"),
}));
vi.mock("@/lib/inbox/pending-document-send", () => ({
  setPendingDocumentSend: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("@/lib/inbox/return-to-active-customer", () => ({
  finishSideCustomerTaskByName: vi.fn().mockResolvedValue(null),
}));
vi.mock("@/lib/documents/document-delivery", () => ({
  buildDocumentPublicUrl: (kind: string, token: string) =>
    `https://village.example.com/${kind === "invoice" ? "invoices" : "quotes"}/${token}`,
  buildDocumentPdfUrl: (kind: string, token: string) =>
    `https://comms.test/api/documents/${kind}/${token}`,
}));
vi.mock("@/lib/context", () => ({
  requireCtx: vi.fn(() => ({
    tenantId: "tenant-A",
    conversationId: "conv-1",
    mode: "provider_dm",
    channel: "sms",
    actorId: "actor-1",
    role: "provider",
    participants: [],
    scopedToProviderProfileId: null,
  })),
}));
vi.mock("@/lib/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock("@/lib/inbox/conversation-customer-focus", () => ({
  isBarePronoun: vi.fn(() => false),
  isDeicticOnly: vi.fn(() => false),
}));

import { draftQuote } from "@/lib/tools/provider/draft-quote";
import {
  normalizeToolHandlerResult,
} from "@/lib/tools/shared/tool-ui-output";

const handler = (
  draftQuote as { handler: (i: unknown, o: unknown) => Promise<unknown> }
).handler;

function resultText(result: unknown): string {
  return normalizeToolHandlerResult(result).text;
}

const crmPriya = {
  customerProfileId: null,
  crmCustomerId: "crm-priya",
  userId: null,
  firstName: "Priya",
  lastName: "Shah",
  phone: "+14045550101",
  email: "priya@example.com",
  addressLine1: "12 Oak St",
  city: "Atlanta",
  state: "GA",
  zip: "30309",
  bookingsWithThisProvider: 0,
  lastBookingAt: null,
  lastInvoiceStatus: null,
  clientNote: null,
  source: "crm" as const,
};

beforeEach(() => {
  vi.clearAllMocks();
  mockLookupCustomerFromCrm.mockResolvedValue([]);
  mockFindExistingCustomerProfileId.mockResolvedValue(null);
  mockConversationEventCreate.mockResolvedValue({ id: "evt-1" });
  mockCreateQuoteDraft.mockResolvedValue({
    ok: true,
    status: 201,
    action: "created",
    warnings: [],
    quote: { id: "quote-1", token: "tok-q1", status: "draft", totalCents: 15000, customerId: null, customerName: "x", notes: null, sentAt: null, createdAt: "", publicPath: "/quotes/tok-q1", lineItems: [] },
  });
});

describe("draft_quote CRM linking", () => {
  it("composed name is draft_quote", () => {
    expect(draftQuote.name).toBe("draft_quote");
  });

  it("hydrates email/phone/customer_id on a single CRM name match (no hardcoded null email)", async () => {
    mockLookupCustomerFromCrm.mockResolvedValueOnce([crmPriya]);
    mockFindExistingCustomerProfileId.mockResolvedValueOnce("cp-priya");

    const result = await handler(
      {
        customerName: "Priya",
        customerAddress: "12 Oak St, Atlanta, GA 30309",
        lineItems: [{ name: "Wash", unitPriceCents: 15000, quantity: 1 }],
      },
      null,
    );

    expect(mockCreateQuoteDraft).toHaveBeenCalledWith(
      "tenant-A",
      expect.objectContaining({
        customerId: "crm-priya",
        customerEmail: "priya@example.com",
        customerPhone: "+14045550101",
        customerAddress: "12 Oak St, Atlanta, GA 30309",
      }),
      "key-1",
    );
    const text = resultText(result);
    expect(text).toMatch(/^OK:/);
    expect(text).toContain("CRM linked");
    expect(text).toContain("Link: https://village.example.com/quotes/tok-q1");
    expect(text).toContain("PDF: https://comms.test/api/documents/quote/tok-q1");
    expect(text).not.toMatch(/Needs contact/i);
    expect(normalizeToolHandlerResult(result).ui).toEqual(
      expect.objectContaining({
        v: 1,
        kind: "record",
        entity: "quote",
        id: "quote-1",
        customerName: "Priya",
        amountCents: 15000,
        status: "Draft",
      }),
    );
    // village builds dashboard links from entity + id; comms sends no route.
    expect(normalizeToolHandlerResult(result).ui).not.toHaveProperty("href");
    expect(mockConversationEventCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          kind: "quote_sent",
          metadata: expect.objectContaining({ statusLabel: "Draft" }),
        }),
      }),
    );
  });

  it("drafts but asks for contact when CRM match has no email or phone", async () => {
    mockLookupCustomerFromCrm.mockResolvedValueOnce([
      {
        ...crmPriya,
        crmCustomerId: "crm-quiet",
        phone: null,
        email: null,
      },
    ]);

    const result = await handler(
      {
        customerName: "Quiet",
        customerAddress: "1 Main St",
        lineItems: [{ name: "Wash", unitPriceCents: 10000, quantity: 1 }],
      },
      null,
    );

    const sent = mockCreateQuoteDraft.mock.calls[0]![1] as Record<string, unknown>;
    expect(sent.customerId).toBe("crm-quiet");
    expect(sent).not.toHaveProperty("customerEmail");
    expect(sent).not.toHaveProperty("customerPhone");
    const text = resultText(result);
    expect(text).toMatch(/^OK:/);
    expect(text).toMatch(/Needs contact/i);
    expect(text).toMatch(/update_customer_contact/);
    const ui = normalizeToolHandlerResult(result).ui;
    expect(ui).toMatchObject({ v: 1, kind: "record", entity: "quote", id: "quote-1" });
  });

  it("asks which customer when multiple CRM matches", async () => {
    mockLookupCustomerFromCrm.mockResolvedValueOnce([
      { ...crmPriya, crmCustomerId: "c1", lastName: "A" },
      { ...crmPriya, crmCustomerId: "c2", lastName: "B" },
    ]);

    const result = await handler(
      {
        customerName: "Priya",
        customerAddress: "1 Main St",
        lineItems: [{ name: "Wash", unitPriceCents: 10000, quantity: 1 }],
      },
      null,
    );

    expect(mockCreateQuoteDraft).not.toHaveBeenCalled();
    expect(resultText(result)).toMatch(/more than one CRM customer/i);
  });

  it("accepts explicit customerEmail param over CRM email", async () => {
    mockLookupCustomerFromCrm.mockResolvedValueOnce([crmPriya]);

    await handler(
      {
        customerName: "Priya",
        customerEmail: "override@example.com",
        customerAddress: "1 Main St",
        lineItems: [{ name: "Wash", unitPriceCents: 10000, quantity: 1 }],
      },
      null,
    );

    expect(mockCreateQuoteDraft).toHaveBeenCalledWith(
      "tenant-A",
      expect.objectContaining({
        customerEmail: "override@example.com",
        customerId: "crm-priya",
      }),
      "key-1",
    );
  });
});
