import { describe, it, expect, vi, beforeEach } from "vitest";

const mockUpsert = vi.hoisted(() => vi.fn());
const mockRecordPayment = vi.hoisted(() => vi.fn());
const mockLookupCustomerFromCrm = vi.hoisted(() => vi.fn());
const mockFindExistingCustomerProfileId = vi.hoisted(() => vi.fn());
const mockConversationEventCreate = vi.hoisted(() => vi.fn());

vi.mock("@/lib/village/records-client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/village/records-client")>()),
  upsertInvoice: mockUpsert,
  recordInvoicePayment: mockRecordPayment,
}));
vi.mock("@/lib/provider/provider-data", () => ({
  lookupCustomerFromCrm: mockLookupCustomerFromCrm,
  lookupCustomer: vi.fn().mockResolvedValue([]),
  getUpcomingBookings: vi.fn().mockResolvedValue([]),
  findExistingCustomerProfileId: mockFindExistingCustomerProfileId,
}));
vi.mock("@/lib/prisma", () => ({
  prisma: {
    actor: { findUnique: vi.fn().mockResolvedValue({ phoneE164: "+14041000006" }) },
    conversationEvent: { create: mockConversationEventCreate },
    conversationContext: { findUnique: vi.fn().mockResolvedValue(null) },
    message: { findFirst: vi.fn().mockResolvedValue(null) },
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

import { draftInvoice } from "@/lib/tools/provider/draft-invoice";
import { normalizeToolHandlerResult } from "@/lib/tools/shared/tool-ui-output";

const handler = (
  draftInvoice as { handler: (i: unknown, o: unknown) => Promise<unknown> }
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

function invoice(overrides: Record<string, unknown> = {}) {
  return {
    id: "inv-1",
    invoiceNumber: "VLG-0007",
    token: "tok-1",
    status: "draft",
    totalCents: 15000,
    tipCents: 0,
    customerName: "Priya",
    ...overrides,
  };
}

function saved(action: "created" | "updated" = "created", overrides: Record<string, unknown> = {}) {
  return {
    ok: true,
    status: action === "created" ? 201 : 200,
    replayed: false,
    action,
    changed: action === "updated" ? ["lineItems"] : [],
    warnings: [],
    invoice: invoice(overrides),
  };
}

const upsertBody = () => mockUpsert.mock.calls[0]![1] as Record<string, unknown>;

beforeEach(() => {
  vi.clearAllMocks();
  mockLookupCustomerFromCrm.mockResolvedValue([]);
  mockFindExistingCustomerProfileId.mockResolvedValue(null);
  mockConversationEventCreate.mockResolvedValue({ id: "evt-1" });
  mockUpsert.mockResolvedValue(saved());
  mockRecordPayment.mockImplementation(async (_t: string, args: { tipCents?: number }) => ({
    ok: true,
    status: 200,
    replayed: false,
    invoice: { ...invoice(), status: "paid", tipCents: args.tipCents ?? 0 },
  }));
});

describe("draft_invoice CRM linking", () => {
  it("hydrates contact + customer_id on a single CRM name match", async () => {
    mockLookupCustomerFromCrm.mockResolvedValueOnce([crmPriya]);
    mockFindExistingCustomerProfileId.mockResolvedValueOnce("cp-priya");

    const result = await handler(
      {
        customerName: "Priya",
        lineItems: [{ name: "Wash", unitPriceCents: 15000, quantity: 1 }],
      },
      null,
    );

    expect(mockUpsert).toHaveBeenCalledWith(
      "tenant-A",
      expect.objectContaining({
        customerId: "crm-priya",
        customerEmail: "priya@example.com",
        customerPhone: "+14045550101",
        customerAddress: "12 Oak St, Atlanta, GA 30309",
      }),
      expect.stringMatching(/^comms:invoices\.upsert:/),
    );
    const text = resultText(result);
    expect(text).toMatch(/^OK:/);
    expect(text).toContain("CRM linked");
    expect(text).toContain("Link: https://village.example.com/invoices/tok-1");
    expect(text).toContain("PDF: https://comms.test/api/documents/invoice/tok-1");
    expect(text).not.toMatch(/Needs contact/i);
    expect(normalizeToolHandlerResult(result).ui).toEqual(
      expect.objectContaining({
        v: 1,
        kind: "record",
        entity: "invoice",
        id: "inv-1",
        customerName: "Priya",
        number: "VLG-0007",
        status: "Draft",
      }),
    );
    // village builds dashboard links from entity + id; comms sends no route.
    expect(normalizeToolHandlerResult(result).ui).not.toHaveProperty("href");
    expect(mockConversationEventCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          kind: "invoice_sent",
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
        firstName: "Quiet",
        lastName: "Customer",
        phone: null,
        email: null,
        addressLine1: null,
        city: null,
        state: null,
        zip: null,
      },
    ]);

    const result = await handler(
      {
        customerName: "Quiet",
        lineItems: [{ name: "Wash", unitPriceCents: 10000, quantity: 1 }],
      },
      null,
    );

    expect(upsertBody()).toMatchObject({ customerId: "crm-quiet" });
    expect(upsertBody()).not.toHaveProperty("customerEmail");
    expect(upsertBody()).not.toHaveProperty("customerPhone");
    const text = resultText(result);
    expect(text).toMatch(/^OK:/);
    expect(text).toMatch(/Needs contact/i);
    expect(text).toMatch(/update_customer_contact/);
  });

  it("asks which customer when multiple CRM matches", async () => {
    mockLookupCustomerFromCrm.mockResolvedValueOnce([
      { ...crmPriya, crmCustomerId: "c1", lastName: "A", phone: null, email: null },
      { ...crmPriya, crmCustomerId: "c2", lastName: "B", phone: null, email: null },
    ]);

    const result = await handler(
      {
        customerName: "Priya",
        lineItems: [{ name: "Wash", unitPriceCents: 10000, quantity: 1 }],
      },
      null,
    );

    expect(mockUpsert).not.toHaveBeenCalled();
    expect(resultText(result)).toMatch(/more than one CRM customer/i);
  });
});

describe("draft_invoice corrections", () => {
  it("edits the open invoice in place and says it was corrected, not added", async () => {
    mockUpsert.mockResolvedValueOnce(saved("updated", { invoiceNumber: "VLG-0024", totalCents: 3000 }));

    const result = await handler(
      {
        customerName: "Toulai Ak",
        lineItems: [{ name: "Lawn mowing", unitPriceCents: 3000, quantity: 1 }],
      },
      null,
    );

    const text = resultText(result);
    expect(text).toContain("This edited VLG-0024 in place (same number and link).");
    expect(text).toContain("corrected");
    expect(upsertBody()).not.toHaveProperty("forceNew");
  });

  it("an edit to a sent invoice is not re-queued as a draft (P3)", async () => {
    mockUpsert.mockResolvedValueOnce(saved("updated", { invoiceNumber: "VLG-0032", status: "sent", totalCents: 31000 }));
    const text = resultText(
      await handler({ customerName: "Georgia", lineItems: [{ name: "Moving help", unitPriceCents: 31000, quantity: 1 }] }, null),
    );
    expect(text).toContain("It was already sent, so the customer's existing link now shows the new amount.");
    expect(text).toContain('"customerNotified":null');
    expect(mockConversationEventCreate).not.toHaveBeenCalled();
  });

  it("asks once about an older open invoice before writing a second one", async () => {
    mockUpsert.mockResolvedValueOnce({
      ok: false,
      status: 409,
      code: "needs_choice",
      error: "open invoice",
      body: {
        candidates: [
          {
            id: "inv-31",
            invoiceNumber: "VLG-0031",
            status: "draft",
            totalCents: 10000,
            bookingId: null,
            createdAt: "2026-10-26T15:00:00.000Z",
            serviceNames: ["Moving help"],
          },
        ],
      },
    });

    const result = await handler(
      { customerName: "Sandra Turley", lineItems: [{ name: "Moving help", unitPriceCents: 8500, quantity: 1 }] },
      null,
    );

    const text = resultText(result);
    expect(text).toMatch(/^ASK FIRST: nothing was saved/);
    expect(text).toContain("VLG-0031 ($100 draft from Oct 26)");
    expect(text).toContain("Change it to $85.00, or add a second invoice?");
    expect(mockConversationEventCreate).not.toHaveBeenCalled();
  });

  it("sends forceNew only when the owner asks for a separate invoice", async () => {
    await handler(
      { customerName: "Sandra Turley", forceNew: true, lineItems: [{ name: "Moving help", unitPriceCents: 8500, quantity: 1 }] },
      null,
    );
    expect(upsertBody()).toMatchObject({ forceNew: true });
  });

  it("says nothing about a correction on a first draft", async () => {
    const result = await handler(
      {
        customerName: "Toulai Ak",
        lineItems: [{ name: "Lawn mowing", unitPriceCents: 2000, quantity: 1 }],
      },
      null,
    );

    expect(resultText(result)).not.toContain("in place");
  });
});

describe("draft_invoice already-paid records", () => {
  it("saves it paid through Village with the tip and method, and sends nothing", async () => {
    const result = await handler(
      {
        customerName: "Georgia Whitfield",
        lineItems: [{ name: "Moving help", unitPriceCents: 25000, quantity: 1 }],
        alreadyPaid: true,
        tipCents: 6000,
        paymentMethod: "cash",
      },
      null,
    );

    expect(mockRecordPayment).toHaveBeenCalledWith(
      "tenant-A",
      { invoiceId: "inv-1", recordOnDraft: true, tipCents: 6000, paymentMethod: "cash" },
      expect.any(String),
    );
    const text = resultText(result);
    expect(text).toContain("Saved as paid. Nothing was sent to the customer");
    expect(normalizeToolHandlerResult(result).ui).toEqual(expect.objectContaining({ status: "Paid" }));
    expect(mockConversationEventCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ metadata: expect.objectContaining({ statusLabel: "Paid" }) }),
      }),
    );
  });

  it("links the invoice to the job get_job_detail named", async () => {
    await handler(
      {
        customerName: "Toulai Ak",
        lineItems: [{ name: "Half-trailer haul off", unitPriceCents: 70000, quantity: 1 }],
        bookingId: "5a3e0000-0000-4000-8000-000000000004",
      },
      null,
    );
    expect(upsertBody()).toMatchObject({ bookingId: "5a3e0000-0000-4000-8000-000000000004" });
  });

  it("defaults to a normal unpaid invoice when alreadyPaid is omitted", async () => {
    const result = await handler(
      {
        customerName: "Toulai Ak",
        lineItems: [{ name: "Junk removal", unitPriceCents: 12500, quantity: 1 }],
      },
      null,
    );

    expect(mockRecordPayment).not.toHaveBeenCalled();
    const text = resultText(result);
    expect(text).toContain("Invoice created");
    expect(text).toContain("Not delivered to the customer yet");
  });

  it("says it was not saved when Village refuses, and never claims a send", async () => {
    mockUpsert.mockResolvedValueOnce({ ok: false, status: 502, code: "unreachable", error: "Village is not answering right now", body: {} });
    const text = resultText(
      await handler({ customerName: "Toulai Ak", lineItems: [{ name: "Wash", unitPriceCents: 100, quantity: 1 }] }, null),
    );
    expect(text).toMatch(/^FAILED:.*It was not saved/);
  });
});
