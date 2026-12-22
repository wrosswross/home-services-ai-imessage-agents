import { describe, it, expect, vi, beforeEach } from "vitest";

const mockFindOpen = vi.hoisted(() => vi.fn());
const mockRecordPayment = vi.hoisted(() => vi.fn());
const mockConversationEventCreate = vi.hoisted(() => vi.fn());

vi.mock("@/lib/provider/open-invoices", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/provider/open-invoices")>()),
  findOpenInvoices: mockFindOpen,
}));
vi.mock("@/lib/village/records-client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/village/records-client")>()),
  recordInvoicePayment: mockRecordPayment,
}));
vi.mock("@/lib/documents/document-delivery", () => ({
  buildDocumentPublicUrl: (kind: string, token: string) =>
    `https://village.example.com/${kind === "invoice" ? "invoices" : "quotes"}/${token}`,
  buildDocumentPdfUrl: (kind: string, token: string) =>
    `https://comms.test/api/documents/${kind}/${token}`,
}));
vi.mock("@/lib/prisma", () => ({
  prisma: { conversationEvent: { create: mockConversationEventCreate } },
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

import { recordPayment } from "@/lib/tools/provider/record-payment";

const handler = (recordPayment as { handler: (i: unknown, o: unknown) => Promise<string> }).handler;

const draftRow = {
  id: "inv-33",
  invoiceNumber: "VLG-0033",
  customerName: "Georgia Whitfield",
  status: "draft",
  totalCents: 25_000,
  createdAt: new Date("2026-11-11T16:00:00.000Z"),
};

const paidInvoice = {
  id: "inv-33",
  invoiceNumber: "VLG-0033",
  status: "paid",
  totalCents: 25_000,
  tipCents: 6_000,
  customerName: "Georgia Whitfield",
  token: "tok-33",
};

beforeEach(() => {
  vi.clearAllMocks();
  mockFindOpen.mockResolvedValue([]);
  mockConversationEventCreate.mockResolvedValue({ id: "evt-1" });
  mockRecordPayment.mockResolvedValue({ ok: true, status: 200, replayed: false, invoice: paidInvoice });
});

describe("record_payment", () => {
  it("'make it paid with a $60 tip' pays the same draft, with no customer message", async () => {
    mockFindOpen.mockResolvedValue([draftRow]);
    const out = await handler(
      { customerName: "Georgia", tipCents: 6000, paymentMethod: "cash" },
      {},
    );

    expect(mockRecordPayment).toHaveBeenCalledWith(
      "tenant-A",
      { invoiceId: "inv-33", recordOnDraft: true, tipCents: 6000, paymentMethod: "cash" },
      expect.stringMatching(/^comms:invoices\.mark-paid:/),
    );
    expect(out).toMatch(/^OK:/);
    expect(out).toContain("$250 + $60 tip = $310");
    expect(out).toContain('"customerNotified":null');
    expect(out).not.toMatch(/receipt is being delivered/i);
  });

  it("does not set recordOnDraft for a sent invoice", async () => {
    mockFindOpen.mockResolvedValue([{ ...draftRow, status: "sent" }]);
    await handler({ invoiceNumber: "VLG-0033" }, {});
    expect(mockRecordPayment.mock.calls[0]![1]).toEqual({ invoiceId: "inv-33" });
  });

  it("asks once when more than one open invoice matches", async () => {
    mockFindOpen.mockResolvedValue([draftRow, { ...draftRow, id: "inv-35", invoiceNumber: "VLG-0035", totalCents: 15_000 }]);
    const out = await handler({ customerName: "Georgia" }, {});
    expect(out).toMatch(/^ASK FIRST/);
    expect(out).toContain("VLG-0033");
    expect(out).toContain("VLG-0035");
    expect(mockRecordPayment).not.toHaveBeenCalled();
  });

  it("reports nothing to pay without writing", async () => {
    const out = await handler({ customerName: "Nobody" }, {});
    expect(out).toMatch(/No open invoice/);
    expect(mockRecordPayment).not.toHaveBeenCalled();
  });

  it("says nothing changed when Village refuses", async () => {
    mockFindOpen.mockResolvedValue([draftRow]);
    mockRecordPayment.mockResolvedValue({
      ok: false,
      status: 400,
      code: "invalid",
      error: "Tip cannot exceed 5x the invoice total",
      body: {},
    });
    const out = await handler({ customerName: "Georgia", tipCents: 9_999_999 }, {});
    expect(out).toMatch(/^FAILED:.*not marked paid/);
  });

  it("needs a number or a name", async () => {
    expect(await handler({}, {})).toMatch(/Which invoice/);
  });
});
