import { beforeEach, describe, expect, it, vi } from "vitest";

const mockRequireInboxTenant = vi.hoisted(() => vi.fn());
const mockSendQuote = vi.hoisted(() => vi.fn());
const mockSendInvoice = vi.hoisted(() => vi.fn());

vi.mock("@/lib/inbox/api-handler", () => ({
  requireInboxTenant: mockRequireInboxTenant,
}));

vi.mock("@/lib/inbox/send-document", () => ({
  sendQuoteDocument: mockSendQuote,
  sendInvoiceDocument: mockSendInvoice,
}));

vi.mock("@/lib/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

vi.mock("@/lib/village/document-usage-client", () => ({ claimDocumentUsage: vi.fn() }));

import { DocumentLimitReachedError } from "@/lib/inbox/document-plan-limit";
import { POST as sendQuote } from "@/app/api/inbox/quotes/[id]/send/route";
import { POST as sendInvoice } from "@/app/api/inbox/invoices/[id]/send/route";

const QUOTE = "44444444-4444-4444-8444-444444444444";

beforeEach(() => {
  vi.clearAllMocks();
  mockRequireInboxTenant.mockReturnValue({ tenantId: "tenant-1" });
  mockSendQuote.mockResolvedValue({
    token: "tok-1",
    publicUrl: "https://village.example.com/quotes/tok-1",
    totalCents: 4000,
    status: "sent",
    customerName: "Ada",
    delivery: { sms: { status: "sent" }, email: { status: "skipped" } },
    deliveries: [{ channel: "sms", status: "sent" }],
  });
});

function request(body: unknown) {
  return new Request("http://localhost/api/inbox/quotes/id/send", {
    method: "POST",
    body: JSON.stringify(body),
  });
}

describe("canonical document send HTTP contract", () => {
  it("accepts the legacy conversationId-only body", async () => {
    const response = await sendQuote(request({ conversationId: null }), {
      params: Promise.resolve({ id: QUOTE }),
    });
    if (!response) throw new Error("Expected an HTTP response");
    expect(response.status).toBe(200);
    expect(mockSendQuote).toHaveBeenCalledWith("tenant-1", QUOTE, null, {});
    const payload = (await response.json()) as { receipt?: unknown };
    expect(payload).not.toHaveProperty("receipt");
  });

  it("passes trimmed smsBody and explicit channels through", async () => {
    await sendQuote(
      request({
        conversationId: null,
        smsBody: "  Ada, quote is ready.  ",
        channels: ["sms"],
      }),
      { params: Promise.resolve({ id: QUOTE }) },
    );
    expect(mockSendQuote).toHaveBeenCalledWith("tenant-1", QUOTE, null, {
      smsBody: "Ada, quote is ready.",
      channels: ["sms"],
    });
  });

  it("rejects an empty enabled SMS body without echoing it", async () => {
    const response = await sendQuote(request({ smsBody: "   " }), {
      params: Promise.resolve({ id: QUOTE }),
    });
    if (!response) throw new Error("Expected an HTTP response");
    expect(response.status).toBe(400);
    const payload = (await response.json()) as { error?: string };
    expect(payload.error).toBe("Invalid request body");
    expect(JSON.stringify(payload)).not.toContain("Ada");
    expect(mockSendQuote).not.toHaveBeenCalled();
  });

  it("returns a server receipt only when send-document persisted one", async () => {
    mockSendQuote.mockResolvedValueOnce({
      token: "tok-1",
      publicUrl: "https://village.example.com/quotes/tok-1",
      delivery: { sms: { status: "sent" }, email: { status: "sent" } },
      deliveries: [
        { channel: "sms", status: "sent" },
        { channel: "email", status: "sent" },
      ],
      receipt: {
        recipient: "Ada",
        channel: "sms",
        timestamp: "2026-08-29T16:00:00.000Z",
        providerActionState: "done",
        externalOutcomeState: "pending",
      },
    });

    const response = await sendQuote(request({}), {
      params: Promise.resolve({ id: QUOTE }),
    });
    if (!response) throw new Error("Expected an HTTP response");
    const payload = (await response.json()) as { receipt?: { recipient: string } };
    expect(payload.receipt?.recipient).toBe("Ada");
  });

  it("keeps the same additive contract on invoice send", async () => {
    mockSendInvoice.mockResolvedValue({
      token: "tok-inv",
      delivery: { sms: { status: "sent" }, email: { status: "sent" } },
      deliveries: [],
    });
    const response = await sendInvoice(
      request({ channels: ["email"] }),
      { params: Promise.resolve({ id: QUOTE }) },
    );
    if (!response) throw new Error("Expected an HTTP response");
    expect(response.status).toBe(200);
    expect(mockSendInvoice).toHaveBeenCalledWith("tenant-1", QUOTE, null, {
      channels: ["email"],
    });
  });
});

describe("monthly plan limit", () => {
  it("returns 403 with Village's upgrade payload so the upgrade sheet opens", async () => {
    mockSendQuote.mockRejectedValue(
      new DocumentLimitReachedError("quote", QUOTE, {
        allowed: false,
        used: 10,
        included: 10,
        resetsOn: "2026-12-01T00:00:00.000Z",
      }),
    );
    const response = await sendQuote(request({ conversationId: null }), {
      params: Promise.resolve({ id: QUOTE }),
    });
    if (!response) throw new Error("Expected an HTTP response");
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({
      error: "Monthly quote limit reached. The quote is saved as a draft.",
      upgrade: {
        reason: "quote_cap",
        used: 10,
        included: 10,
        resetsOn: "2026-12-01T00:00:00.000Z",
        documentId: QUOTE,
      },
    });
  });

  it("does the same for invoices", async () => {
    mockSendInvoice.mockRejectedValue(
      new DocumentLimitReachedError("invoice", QUOTE, {
        allowed: false,
        used: 5,
        included: 5,
        resetsOn: null,
      }),
    );
    const response = await sendInvoice(request({ conversationId: null }), {
      params: Promise.resolve({ id: QUOTE }),
    });
    if (!response) throw new Error("Expected an HTTP response");
    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({
      upgrade: { reason: "invoice_cap", used: 5, included: 5, documentId: QUOTE },
    });
  });
});
