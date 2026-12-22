// send_quote / send_invoice queue the send; the gateway's
// document transport delivers it after the hold and reports honestly to the
// owner. Incidents these lock in:
// - a provider was told his invoice had been texted when no text went out;
// - 2026-09-11: Bryce's $60 receipt went out on a turn about Remy while Remy's
//   group was live. Sends to someone other than the live group customer must
//   be named by the provider or held with a question.
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  doc: null as Record<string, unknown> | null,
  queue: vi.fn(),
  inFlight: vi.fn(),
  sendQuoteDocument: vi.fn(),
  sendInvoiceDocument: vi.fn(),
  notify: vi.fn(),
  track: vi.fn(),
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
vi.mock("@/lib/logger", () => ({ logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() } }));
vi.mock("@/lib/sending/sendable-document", () => ({ loadSendableDocument: vi.fn(async () => mocks.doc) }));
vi.mock("@/lib/sending/queue-document-send", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/sending/queue-document-send")>()),
  queueDocumentSend: mocks.queue,
}));
vi.mock("@/lib/inbox/in-flight-customer-group", () => ({ findInFlightCustomerGroup: mocks.inFlight }));
vi.mock("@/lib/inbox/send-document", () => ({
  sendQuoteDocument: mocks.sendQuoteDocument,
  sendInvoiceDocument: mocks.sendInvoiceDocument,
}));
vi.mock("@/lib/delivery/notify-provider", () => ({ notifyProvider: mocks.notify }));
vi.mock("@/lib/posthog/track-provider", () => ({ trackProviderEvent: mocks.track }));
vi.mock("@/lib/village/document-usage-client", () => ({ claimDocumentUsage: vi.fn() }));

import { DocumentLimitReachedError } from "@/lib/inbox/document-plan-limit";
import { DocumentNotSendableError } from "@/lib/sending/not-sendable";
import { sendDocumentTransport } from "@/lib/gateway/transport";
import { sendInvoice } from "@/lib/tools/provider/send-invoice";
import { sendQuote } from "@/lib/tools/provider/send-quote";

const sendQuoteHandler = (sendQuote as { handler: (i: unknown, o: unknown) => Promise<string> }).handler;
const sendInvoiceHandler = (sendInvoice as { handler: (i: unknown, o: unknown) => Promise<string> }).handler;

const doc = (overrides: Record<string, unknown> = {}) => ({
  kind: "invoice",
  id: "doc-1",
  token: "tok-inv",
  status: "draft",
  number: "VLG-0040",
  totalCents: 11500,
  customerName: "Georgia Whitfield",
  customerPhone: "+15555550101",
  customerEmail: "georgia@example.com",
  customerId: null,
  bookingId: null,
  createdAt: new Date(),
  ...overrides,
});

beforeEach(() => {
  vi.clearAllMocks();
  mocks.doc = doc();
  mocks.inFlight.mockResolvedValue(null);
  mocks.notify.mockResolvedValue({ ok: true });
  mocks.queue.mockImplementation(async () => ({ status: "queued", doc: mocks.doc, sendAt: new Date(), channel: "sms" }));
});

describe("send tools queue the send", () => {
  it("send_invoice queues the invoice by id and says cancel stops it", async () => {
    const result = await sendInvoiceHandler({ token: "tok-inv" }, null);
    expect(mocks.queue).toHaveBeenCalledWith(
      expect.objectContaining({ tenantId: "tenant-A", conversationId: "conv-1", kind: "invoice", document: { id: "doc-1" } }),
    );
    expect(result).toMatch(/^OK: the invoice VLG-0040 for Georgia Whitfield \(\$115\) goes to Georgia Whitfield by text/);
    expect(result).toContain('"cancel" stops it');
  });

  it("send_quote passes confirmed through after an ASK FIRST yes", async () => {
    mocks.doc = doc({ kind: "quote", number: null, token: "tok-abc", customerName: "Karen Williams" });
    await sendQuoteHandler({ token: "tok-abc", confirmed: true }, null);
    expect(mocks.queue).toHaveBeenCalledWith(expect.objectContaining({ kind: "quote", confirmed: true }));
  });

  it("returns FAILED when the token is unknown", async () => {
    mocks.doc = null;
    const result = await sendQuoteHandler({ token: "missing" }, null);
    expect(result.startsWith("FAILED:")).toBe(true);
    expect(mocks.queue).not.toHaveBeenCalled();
  });

  it("monthly limit: not sent, draft kept, Lite offered once", async () => {
    mocks.doc = doc({ kind: "quote", number: null, token: "tok-abc", customerName: "Karen Williams" });
    mocks.queue.mockResolvedValueOnce({
      status: "plan_limit",
      doc: mocks.doc,
      error: new DocumentLimitReachedError("quote", "doc-1", {
        allowed: false,
        used: 10,
        included: 10,
        resetsOn: "2026-12-01T00:00:00.000Z",
      }),
    });
    const result = await sendQuoteHandler({ token: "tok-abc" }, null);
    expect(result).toMatch(/^FAILED: NOT SENT/);
    expect(result).toContain("Free includes 10 quotes a month");
    expect(result).toContain("get_billing_link (action lite)");
  });
});

describe("send tools scope to the customer in flight", () => {
  beforeEach(() => {
    mocks.inFlight.mockResolvedValue({
      conversationId: "remy-group",
      customerActorId: "remy-actor",
      customerFirstName: "Remy",
      customerDisplayName: "Remy",
      lastInboundAt: new Date(),
    });
    mocks.doc = doc({ id: "doc-bryce", customerName: "Bryce Tran", totalCents: 6000 });
  });

  it("holds Bryce's receipt with a question when Remy is live and nobody named Bryce", async () => {
    const result = await sendInvoiceHandler({ token: "tok-bryce" }, null);
    expect(mocks.queue).not.toHaveBeenCalled();
    expect(result).toContain("Remy");
    expect(result).toContain("Bryce");
    expect(result).toMatch(/Did you mean/);
  });

  it("sends Bryce's receipt when the provider named Bryce", async () => {
    await sendInvoiceHandler({ token: "tok-bryce", customerName: "Bryce" }, null);
    expect(mocks.queue).toHaveBeenCalledWith(expect.objectContaining({ document: { id: "doc-bryce" } }));
  });

  it("sends to the live group customer without a name", async () => {
    mocks.doc = doc({ id: "doc-remy", customerName: "Remy", kind: "quote" });
    await sendQuoteHandler({ token: "tok-remy" }, null);
    expect(mocks.queue).toHaveBeenCalledWith(expect.objectContaining({ document: { id: "doc-remy" } }));
  });
});

describe("the document transport reports delivery honestly after the hold", () => {
  const base = {
    sendId: "s1",
    tenantId: "tenant-A",
    conversationId: "conv-1",
    customerActorId: null,
    customerId: null,
    bookingId: null,
    recipient: "+15555550101",
    body: "Invoice",
    subject: null,
    messageType: null,
  };
  const result = (delivery: unknown, extra: Record<string, unknown> = {}) => ({
    token: "tok-inv",
    publicUrl: "https://test.village.example.com/invoices/tok-inv",
    totalCents: 11500,
    status: "sent",
    customerName: "Georgia Whitfield",
    delivery,
    ...extra,
  });

  it("delivers owner-requested and stays quiet when the promised text went", async () => {
    mocks.sendInvoiceDocument.mockResolvedValueOnce(result({ sms: { status: "sent" }, email: { status: "sent" } }));
    const out = await sendDocumentTransport({ ...base, channel: "sms", document: { type: "invoice", id: "doc-1" } });
    expect(mocks.sendInvoiceDocument).toHaveBeenCalledWith("tenant-A", "doc-1", "conv-1", { ownerRequested: true });
    expect(out.status).toBe("sent");
    expect(mocks.notify).not.toHaveBeenCalled();
  });

  it("tells the owner when the text failed even though the email went", async () => {
    mocks.sendInvoiceDocument.mockResolvedValueOnce(
      result({ sms: { status: "failed", reason: "carrier rejected the message" }, email: { status: "sent" } }),
    );
    const out = await sendDocumentTransport({ ...base, channel: "sms", document: { type: "invoice", id: "doc-1" } });
    expect(out.status).toBe("sent");
    const message = mocks.notify.mock.calls[0]![0].message as string;
    expect(message).toContain("emailed to Georgia Whitfield");
    expect(message).toContain("text NOT delivered (carrier rejected the message)");
  });

  it("a send that reached no one is failed, and the owner gets the link", async () => {
    mocks.sendQuoteDocument.mockResolvedValueOnce(
      result(
        { sms: { status: "skipped", reason: "customer replied STOP to texts" }, email: { status: "skipped", reason: "no email on file" } },
        { publicUrl: "https://test.village.example.com/quotes/tok-abc", customerName: "Karen Williams" },
      ),
    );
    const out = await sendDocumentTransport({ ...base, channel: "sms", document: { type: "quote", id: "doc-1" } });
    expect(out).toEqual({ status: "failed", reason: "not_delivered" });
    const message = mocks.notify.mock.calls[0]![0].message as string;
    expect(message).toContain("customer replied STOP to texts");
    expect(message).toContain("https://test.village.example.com/quotes/tok-abc");
    expect(message).not.toContain("?preview=1");
    expect(mocks.track).not.toHaveBeenCalled();
  });

  it("tracks quote_sent as a text send on the first delivery only", async () => {
    mocks.sendQuoteDocument.mockResolvedValueOnce(result({ sms: { status: "sent" }, email: { status: "sent" } }, { totalCents: 29900 }));
    await sendDocumentTransport({ ...base, channel: "sms", document: { type: "quote", id: "doc-1" } });
    expect(mocks.track).toHaveBeenCalledWith("tenant-A", "quote_sent", { quote_id: "doc-1", total_cents: 29900, source: "text" });

    mocks.track.mockClear();
    mocks.sendQuoteDocument.mockResolvedValueOnce(
      result({ sms: { status: "sent" }, email: { status: "sent" } }, { alreadySent: true }),
    );
    await sendDocumentTransport({ ...base, channel: "sms", document: { type: "quote", id: "doc-1" } });
    expect(mocks.track).not.toHaveBeenCalled();
  });

  it("a quote withdrawn inside the hold doesn't go out, and the owner is told", async () => {
    mocks.sendQuoteDocument.mockRejectedValueOnce(new DocumentNotSendableError("quote", "withdrawn"));
    const out = await sendDocumentTransport({ ...base, channel: "sms", document: { type: "quote", id: "doc-1" } });
    expect(out).toEqual({ status: "suppressed", reason: "document_withdrawn" });
    expect(mocks.notify.mock.calls[0]![0].message).toContain("withdrawn before it sent");
  });

  it("at the plan limit after the hold: suppressed, and the owner is told", async () => {
    mocks.sendInvoiceDocument.mockRejectedValueOnce(
      new DocumentLimitReachedError("invoice", "doc-1", { allowed: false, used: 5, included: 5, resetsOn: "2026-12-01T00:00:00.000Z" }),
    );
    const out = await sendDocumentTransport({ ...base, channel: "sms", document: { type: "invoice", id: "doc-1" } });
    expect(out).toEqual({ status: "suppressed", reason: "plan_limit" });
    expect(mocks.notify).toHaveBeenCalled();
  });
});
