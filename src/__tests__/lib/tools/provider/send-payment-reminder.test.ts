// "remind her to pay" always does something.
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  open: [] as Array<Record<string, unknown>>,
  info: { cardPaymentsReady: true, note: null as string | null, askForNote: false },
  queueDoc: vi.fn(),
  queueText: vi.fn(),
  lastJob: null as unknown,
  markAsked: vi.fn(),
  paid: null as unknown,
  autopayPending: false,
}));

vi.mock("@/lib/context", () => ({
  requireCtx: () => ({ tenantId: "t1", conversationId: "owner-thread", mode: "provider_dm", role: "provider" }),
}));
vi.mock("@/lib/logger", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock("@/lib/provider/open-invoices", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/provider/open-invoices")>()),
  findOpenInvoices: vi.fn(async () => mocks.open),
}));
vi.mock("@/lib/provider/provider-data", () => ({
  getProviderSnapshot: vi.fn(async () => ({ businessName: "Haul Away Co" })),
}));
vi.mock("@/lib/scheduling/timezone", () => ({ getProviderTimezone: vi.fn(async () => "America/New_York") }));
vi.mock("@/lib/sending/payment-reminder", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/sending/payment-reminder")>()),
  loadPaymentInfo: vi.fn(async () => mocks.info),
  markPaymentNoteAsked: mocks.markAsked,
  findLastJob: vi.fn(async () => mocks.lastJob),
  findLatestPaidInvoice: vi.fn(async () => mocks.paid),
  queueReminderText: mocks.queueText,
}));
vi.mock("@/lib/sending/queue-document-send", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/sending/queue-document-send")>()),
  queueDocumentSend: mocks.queueDoc,
}));
vi.mock("@/lib/sending/sendable-document", () => ({
  loadSendableDocument: vi.fn(async () => ({
    kind: "invoice",
    id: "inv-sent",
    token: "tok-sent",
    status: "sent",
    number: "VLG-0035",
    totalCents: 15000,
    customerName: "Georgia",
    customerPhone: "+15555550101",
    customerEmail: null,
    customerId: null,
    bookingId: null,
    createdAt: new Date(),
    autopayPending: mocks.autopayPending,
  })),
}));
vi.mock("@/lib/tools/provider/crm-contact-hydrate", () => ({
  hydrateCrmContact: vi.fn(async () => ({ status: "ok", customerPhone: "+15555550101", customerEmail: null, customerId: null })),
}));

import { sendPaymentReminder } from "@/lib/tools/provider/send-payment-reminder";

const run = (input: Record<string, unknown>) =>
  (sendPaymentReminder.handler as (i: unknown, o: unknown) => Promise<string>)(input, null);

const draftRow = { id: "inv-draft", invoiceNumber: "VLG-0035", customerName: "Georgia", status: "draft", totalCents: 15000, createdAt: new Date() };

beforeEach(() => {
  mocks.open = [];
  mocks.info = { cardPaymentsReady: true, note: null, askForNote: false };
  mocks.lastJob = null;
  mocks.paid = null;
  mocks.autopayPending = false;
  mocks.markAsked.mockReset();
  mocks.queueDoc.mockReset().mockResolvedValue({
    status: "queued",
    doc: { kind: "invoice", id: "inv-draft", token: "tok", number: "VLG-0035", totalCents: 15000, customerName: "Georgia" },
    sendAt: new Date(),
    channel: "sms",
  });
  mocks.queueText.mockReset().mockImplementation(async (i: { body: string }) => ({ status: "queued", channel: "sms", body: i.body }));
});

describe("send_payment_reminder", () => {
  it("a draft invoice is sent, and that is the reminder", async () => {
    mocks.open = [draftRow];
    const out = await run({ customerName: "Ms.Georgia" });
    expect(mocks.queueDoc).toHaveBeenCalledWith(expect.objectContaining({ kind: "invoice", document: { id: "inv-draft" } }));
    expect(out).toContain("still a draft, so sending it is the reminder");
    expect(out).toContain("OK: the invoice VLG-0035 for Georgia ($150)");
  });

  it("a sent invoice gets a reminder text with its link", async () => {
    mocks.open = [{ ...draftRow, id: "inv-sent", status: "sent" }];
    const out = await run({ customerName: "Georgia" });
    const body = mocks.queueText.mock.calls[0]![0].body as string;
    expect(body).toContain("invoice VLG-0035 for $150");
    expect(body).toContain("https://");
    expect(out).toMatch(/^OK: a reminder goes to Georgia by text/);
  });

  // A reminder carries a Pay link; the saved card is being charged.
  it("a sent invoice autopay is charging gets no reminder; the owner hears why", async () => {
    mocks.open = [{ ...draftRow, id: "inv-sent", status: "sent" }];
    mocks.autopayPending = true;
    const out = await run({ customerName: "Georgia" });
    expect(mocks.queueText).not.toHaveBeenCalled();
    expect(out).toMatch(/^OK: nothing sent\. Georgia's visit is being charged to the card on file/);
  });

  it("no invoice: a plain reminder for the last job's price, never a refusal", async () => {
    mocks.lastJob = {
      bookingId: "b1",
      priceCents: 15000,
      service: "moving help",
      scheduledAt: new Date("2026-11-14T15:00:00.000Z"),
      customerPhone: null,
      customerEmail: null,
      customerId: null,
    };
    const out = await run({ customerName: "Georgia" });
    expect(mocks.queueText.mock.calls[0]![0].body).toBe(
      "Hi Georgia, a friendly reminder from Haul Away Co: $150 for moving help on Nov 14. Thank you!",
    );
    expect(out).toMatch(/^OK:/);
  });

  it("a paid invoice gets no reminder; the owner hears it's paid", async () => {
    mocks.paid = { invoiceNumber: "VLG-0035", totalCents: 15000, paidAt: new Date("2026-11-20T15:00:00.000Z") };
    const out = await run({ customerName: "Georgia" });
    expect(out).toMatch(/^OK: nothing sent\. Georgia's invoice VLG-0035 \(\$150\) is already paid/);
    expect(mocks.queueText).not.toHaveBeenCalled();
  });

  it("'Ms.Georgia' is looked up as Georgia", async () => {
    mocks.open = [draftRow];
    await run({ customerName: "Ms.Georgia" });
    const { findOpenInvoices } = await import("@/lib/provider/open-invoices");
    expect(vi.mocked(findOpenInvoices)).toHaveBeenCalledWith("t1", { customerName: "Georgia" });
  });

  it("no invoice and no price: asks for the amount", async () => {
    expect(await run({ customerName: "Georgia" })).toMatch(/^ASK FIRST: .*how much/);
  });

  it("the first time card payments aren't set up and there's no note, asks how they get paid", async () => {
    mocks.info = { cardPaymentsReady: false, note: null, askForNote: true };
    mocks.open = [{ ...draftRow, status: "sent" }];
    const out = await run({ customerName: "Georgia" });
    expect(out).toMatch(/^ASK FIRST: nothing was sent yet/);
    expect(out).toContain("save_payment_note");
    expect(mocks.markAsked).toHaveBeenCalled();
    expect(mocks.queueText).not.toHaveBeenCalled();
  });

  it("two open invoices: asks which one", async () => {
    mocks.open = [draftRow, { ...draftRow, id: "inv-2", invoiceNumber: "VLG-0036", status: "sent" }];
    expect(await run({ customerName: "Georgia" })).toMatch(/^ASK FIRST: Georgia has 2 open invoices/);
  });
});
