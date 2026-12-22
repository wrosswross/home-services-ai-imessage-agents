// Sending rules: ask once, then remember; owner links carry ?preview=1;
// reminders never need a pay link; a payment note stands in when card
// payments aren't set up.
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  pref: null as boolean | null,
  savePref: vi.fn(),
  queue: vi.fn(),
  pendingFacts: {} as Record<string, unknown>,
  outboundSince: 1,
}));

vi.mock("@/lib/logger", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock("@/lib/gateway/deps", () => ({ gatewayDeps: {} }));
vi.mock("@/lib/sending/auto-send-preference", () => ({
  AUTO_SEND_QUESTION: "Want me to send invoices to customers as soon as I make them?",
  readAutoSendDocuments: vi.fn(async () => mocks.pref),
  saveAutoSendDocuments: mocks.savePref,
}));
vi.mock("@/lib/sending/queue-document-send", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/sending/queue-document-send")>()),
  queueDocumentSend: mocks.queue,
}));
vi.mock("@/lib/calendar/calendar-facts", () => ({
  loadCollectedFacts: vi.fn(async () => ({ ...mocks.pendingFacts })),
  mergeCollectedFacts: vi.fn(async (_id: string, patch: Record<string, unknown>) => {
    Object.assign(mocks.pendingFacts, patch);
  }),
}));
vi.mock("@/lib/prisma", () => ({
  prisma: {
    message: { count: vi.fn(async () => mocks.outboundSince) },
    conversationContext: {
      upsert: vi.fn(async ({ update }: { update: { collectedFacts: Record<string, unknown> } }) => {
        mocks.pendingFacts = { ...update.collectedFacts };
      }),
    },
  },
}));
vi.mock("@/lib/inbox/in-flight-customer-group", () => ({ findInFlightCustomerGroup: vi.fn(async () => null) }));

import { tryExecutePendingDocumentSend } from "@/lib/inbox/pending-document-send";
import { sendAfterDraft } from "@/lib/sending/send-after-draft";
import { reminderBody } from "@/lib/sending/payment-reminder";
import { ownerLink } from "@/lib/tools/provider/document-create-result";

const DOC = {
  kind: "invoice",
  id: "33333333-3333-4333-8333-333333333333",
  token: "tok-georgia",
  status: "draft",
  number: "VLG-0035",
  totalCents: 15000,
  customerName: "Georgia",
  customerPhone: "+15555550101",
  customerEmail: null,
  customerId: null,
  bookingId: null,
  createdAt: new Date(),
};

const ctx = {
  tenantId: "t1",
  conversationId: "owner-thread",
  mode: "provider_dm",
  role: "provider",
  actorId: "owner",
  participants: [],
} as never;

const draft = (ownerAskedToSend = false) =>
  sendAfterDraft({
    tenantId: "t1",
    conversationId: "owner-thread",
    kind: "invoice",
    documentId: DOC.id,
    token: DOC.token,
    customerName: "Georgia",
    ownerAskedToSend,
    isPaid: false,
  });

beforeEach(() => {
  mocks.pref = null;
  mocks.pendingFacts = {};
  mocks.outboundSince = 1;
  mocks.savePref.mockReset().mockResolvedValue(undefined);
  mocks.queue.mockReset().mockResolvedValue({ status: "queued", doc: DOC, sendAt: new Date(), channel: "sms" });
});

describe("ask once, then remember", () => {
  it("the first invoice without a send verb asks the one auto-send question", async () => {
    const out = await draft();
    expect(out.sendInstruction).toContain('"Want me to send invoices to customers as soon as I make them?"');
    expect(mocks.queue).not.toHaveBeenCalled();
    expect(mocks.pendingFacts.pending_document_send).toMatchObject({ askedAutoSend: true, token: DOC.token });
  });

  it("a bare 'ok' counts as yes: it saves the answer and sends this one", async () => {
    await draft();
    const reply = await tryExecutePendingDocumentSend(ctx, "ok");
    expect(mocks.savePref).toHaveBeenCalledWith("t1", true);
    expect(mocks.queue).toHaveBeenCalledWith(expect.objectContaining({ document: { id: DOC.id } }));
    expect(reply?.text).toBe(
      "Sending Georgia the $150 invoice in a minute. Say cancel to stop it. I'll send them as soon as I make them from now on.",
    );
  });

  it("the next invoice is sent with no question once they said yes", async () => {
    mocks.pref = true;
    const out = await draft();
    expect(out.queued).toBe(true);
    expect(mocks.queue).toHaveBeenCalledOnce();
  });

  it("a no is saved too, and this one waits for their word", async () => {
    await draft();
    const reply = await tryExecutePendingDocumentSend(ctx, "no");
    expect(mocks.savePref).toHaveBeenCalledWith("t1", false);
    expect(mocks.queue).not.toHaveBeenCalled();
    expect(reply?.text).toMatch(/check with you before sending/);
  });

  it("a bare ok after another exchange is about that, not the old send question", async () => {
    await draft();
    mocks.outboundSince = 3;
    expect(await tryExecutePendingDocumentSend(ctx, "ok")).toBeNull();
    expect(await tryExecutePendingDocumentSend(ctx, "no")).toBeNull();
    expect(mocks.queue).not.toHaveBeenCalled();
    expect(mocks.savePref).not.toHaveBeenCalled();
    // Saying send still sends.
    await tryExecutePendingDocumentSend(ctx, "send it");
    expect(mocks.queue).toHaveBeenCalledOnce();
  });

  it("a paid receipt never goes out on a bare ok", async () => {
    await sendAfterDraft({
      tenantId: "t1",
      conversationId: "owner-thread",
      kind: "invoice",
      documentId: DOC.id,
      token: DOC.token,
      customerName: "Georgia",
      ownerAskedToSend: false,
      isPaid: true,
    });
    expect(await tryExecutePendingDocumentSend(ctx, "ok")).toBeNull();
    expect(await tryExecutePendingDocumentSend(ctx, "👍")).toBeNull();
    expect(mocks.queue).not.toHaveBeenCalled();
  });

  it("thanks is never a yes", async () => {
    await draft();
    expect(await tryExecutePendingDocumentSend(ctx, "thanks")).toBeNull();
    expect(mocks.queue).not.toHaveBeenCalled();
  });

  it("'invoice Sandra $85 and send it' sends with no question", async () => {
    const out = await draft(true);
    expect(mocks.queue).toHaveBeenCalledOnce();
    expect(out.sendInstruction).toContain("Sending was handled in this same call");
  });
});

describe("links Vinny gives the owner", () => {
  it("carry ?preview=1 so the owner's own open never counts as the customer's", () => {
    expect(ownerLink("https://village.example.com/invoices/tok")).toBe("https://village.example.com/invoices/tok?preview=1");
  });
});

describe("reminder text", () => {
  it("with no invoice: the plain reminder from the spec", () => {
    expect(
      reminderBody({
        customerName: "Georgia Whitfield",
        businessName: "Haul Away Co",
        amountCents: 15000,
        what: "moving help",
        on: "Nov 14",
        link: null,
        info: { cardPaymentsReady: true, note: null, askForNote: false },
      }),
    ).toBe("Hi Georgia, a friendly reminder from Haul Away Co: $150 for moving help on Nov 14. Thank you!");
  });

  it("without card payments it shows the payment note and no pay button line", () => {
    const body = reminderBody({
      customerName: "Georgia",
      businessName: "Haul Away Co",
      amountCents: 15000,
      what: null,
      on: null,
      invoiceNumber: "VLG-0035",
      link: "https://village.example.com/invoices/tok",
      info: { cardPaymentsReady: false, note: "Venmo @tobin", askForNote: false },
    });
    expect(body).toContain("How to pay: Venmo @tobin.");
    expect(body).not.toMatch(/pay here/i);
    expect(body).toContain("https://village.example.com/invoices/tok");
  });

  it("with card payments, the link is where they pay", () => {
    const body = reminderBody({
      customerName: "Georgia",
      businessName: "Haul Away Co",
      amountCents: 15000,
      what: null,
      on: null,
      invoiceNumber: "VLG-0035",
      link: "https://village.example.com/invoices/tok",
      info: { cardPaymentsReady: true, note: null, askForNote: false },
    });
    expect(body).toBe(
      "Hi Georgia, a friendly reminder from Haul Away Co: invoice VLG-0035 for $150. You can pay here: https://village.example.com/invoices/tok Thank you!",
    );
  });
});
