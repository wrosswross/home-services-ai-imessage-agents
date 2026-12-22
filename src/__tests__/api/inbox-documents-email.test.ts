// Tests for the internal document-email endpoint used by the Village app to
// deliver quote/invoice emails through the tenant's comms AgentMail inbox.

import { describe, it, expect, vi, beforeEach } from "vitest";

const mockSendOutboundEmail = vi.hoisted(() => vi.fn());
const mockRequireInboxTenant = vi.hoisted(() => vi.fn());

vi.mock("@/lib/channels/agentmail/outbound", () => ({
  sendOutboundEmail: mockSendOutboundEmail,
}));

vi.mock("@/lib/inbox/api-handler", () => ({
  requireInboxTenant: mockRequireInboxTenant,
}));

vi.mock("@/lib/logger", () => ({
  logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() },
}));

import { POST } from "@/app/api/inbox/documents/email/route";

const TENANT = "11111111-1111-1111-1111-111111111111";

function req(body: unknown) {
  return new Request("http://localhost/api/inbox/documents/email", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mockRequireInboxTenant.mockReturnValue({ tenantId: TENANT });
  mockSendOutboundEmail.mockResolvedValue({
    messageId: "m1",
    threadId: "t1",
    status: "sent",
  });
});

describe("POST /api/inbox/documents/email", () => {
  it("rejects unauthenticated requests", async () => {
    mockRequireInboxTenant.mockReturnValue({
      error: Response.json({ error: "no" }, { status: 401 }),
    });
    const res = await POST(req({ kind: "quote" }));
    expect(res.status).toBe(401);
    expect(mockSendOutboundEmail).not.toHaveBeenCalled();
  });

  it("returns 400 on an invalid body", async () => {
    const res = await POST(req({ kind: "nope", toEmail: "x" }));
    expect(res.status).toBe(400);
    expect(mockSendOutboundEmail).not.toHaveBeenCalled();
  });

  it("sends a quote email with the quote_delivery trigger + PDF attachment", async () => {
    const pdfBase64 = Buffer.from("pdf-bytes").toString("base64");
    const res = await POST(
      req({
        kind: "quote",
        toEmail: "jane@example.com",
        toName: "Jane",
        subject: "Quote from Joe",
        bodyText: "Here is your quote.",
        bodyHtml: "<p>Here is your quote.</p>",
        pdfBase64,
        pdfFilename: "quote.pdf",
      }),
    );

    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toMatchObject({ ok: true, status: "sent" });

    const arg = mockSendOutboundEmail.mock.calls[0]![0];
    expect(arg.tenantId).toBe(TENANT);
    expect(arg.trigger).toBe("quote_delivery");
    expect(arg.toEmail).toBe("jane@example.com");
    expect(arg.ccProviderEmail).toBe(true);
    expect(arg.attachments[0].filename).toBe("quote.pdf");
    expect(Buffer.isBuffer(arg.attachments[0].content)).toBe(true);
  });

  it("maps invoice kind to the invoice_delivery trigger", async () => {
    await POST(
      req({
        kind: "invoice",
        toEmail: "jane@example.com",
        subject: "Invoice INV-001",
        bodyText: "Here is your invoice.",
      }),
    );
    expect(mockSendOutboundEmail.mock.calls[0]![0].trigger).toBe("invoice_delivery");
  });

  it("treats a queued result as success", async () => {
    mockSendOutboundEmail.mockResolvedValue({
      messageId: "",
      threadId: "",
      status: "queued",
      reason: "quiet_hours",
    });
    const res = await POST(
      req({
        kind: "quote",
        toEmail: "jane@example.com",
        subject: "Quote",
        bodyText: "body",
      }),
    );
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toMatchObject({ ok: true, status: "queued" });
  });

  it("returns 502 when delivery is blocked", async () => {
    mockSendOutboundEmail.mockResolvedValue({
      messageId: "",
      threadId: "",
      status: "blocked",
      reason: "outbound_email_disabled",
    });
    const res = await POST(
      req({
        kind: "quote",
        toEmail: "jane@example.com",
        subject: "Quote",
        bodyText: "body",
      }),
    );
    expect(res.status).toBe(502);
  });
});
