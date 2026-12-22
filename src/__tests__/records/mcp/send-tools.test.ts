import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const quoteFindFirst = vi.fn();
const invoiceFindFirst = vi.fn();
const profileFindUnique = vi.fn();
const idemFindUnique = vi.fn();
const idemCreate = vi.fn();
const sendQuoteForUser = vi.fn();
const sendInvoiceForUser = vi.fn();
const sendInvoiceReminderForUser = vi.fn();

vi.mock("@/records/lib/prisma", () => ({
  prisma: {
    quote: { findFirst: (...a: unknown[]) => quoteFindFirst(...a) },
    invoice: { findFirst: (...a: unknown[]) => invoiceFindFirst(...a) },
    providerProfile: { findUnique: (...a: unknown[]) => profileFindUnique(...a) },
    mcpIdempotencyKey: {
      findUnique: (...a: unknown[]) => idemFindUnique(...a),
      create: (...a: unknown[]) => idemCreate(...a),
      update: vi.fn(),
      delete: vi.fn(),
    },
  },
}));
vi.mock("@/records/lib/quotes/send", () => ({
  sendQuoteForUser: (...a: unknown[]) => sendQuoteForUser(...a),
}));
vi.mock("@/records/lib/invoices/send", async () => {
  const actual = await vi.importActual<typeof import("@/records/lib/invoices/send")>("@/records/lib/invoices/send");
  return {
    invoiceReminderBlocker: actual.invoiceReminderBlocker,
    invoiceReminderText: actual.invoiceReminderText,
    // Card payments on: the reminder carries the pay link (E7 covered in its own test).
    loadReminderPayment: async () => ({ cardPaymentsReady: true, note: null }),
    sendInvoiceForUser: (...a: unknown[]) => sendInvoiceForUser(...a),
    sendInvoiceReminderForUser: (...a: unknown[]) => sendInvoiceReminderForUser(...a),
  };
});
vi.mock("@/records/lib/site-url", () => ({ getSiteUrl: () => "https://village.example.com" }));

import { confirmSend, prepareSend } from "@/records/lib/mcp/tools/send-tools";
import { issueSendConfirmation, verifySendConfirmation } from "@/records/lib/mcp/send-confirmation";

const QUOTE_ID = "3f0c2f5e-6d6b-4a59-9a3a-1f2e3d4c5b6a";
const INVOICE_ID = "5d4c3b2a-1f0e-4d9c-8b7a-6f5e4d3c2b1a";

function ctx(overrides: Record<string, unknown> = {}) {
  return {
    providerProfileId: "profile-a",
    userId: "user-a",
    stytchUserId: "stytch-a",
    scopes: ["village:read", "village:write"],
    grantId: "grant-a",
    clientId: "client-a",
    clientName: "Claude",
    ...overrides,
  } as Parameters<typeof prepareSend>[0];
}

function payload(result: { content: { text: string }[] }) {
  return JSON.parse(result.content[0]?.text ?? "{}");
}

function draftQuote(overrides: Record<string, unknown> = {}) {
  return {
    id: QUOTE_ID,
    status: "draft",
    token: "qtok",
    customerName: "Sofia Alvarez",
    customerPhone: "+15555550101",
    customerEmail: "sofia@example.com",
    totalCents: 20000,
    addressLine1: "12 Maple St",
    city: "Austin",
    state: "TX",
    zip: "78701",
    latitude: 30.2672,
    longitude: -97.7431,
    lineItems: [{ name: "Spring cleanup", type: "service", parentLineItemId: null }],
    ...overrides,
  };
}

function sentInvoice(overrides: Record<string, unknown> = {}) {
  return {
    id: INVOICE_ID,
    status: "overdue",
    token: "itok",
    invoiceNumber: "VLG-0007",
    customerName: "Ben Carter",
    customerPhone: "+15555550102",
    customerEmail: null,
    totalCents: 15000,
    ...overrides,
  };
}

describe("MCP send tools", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv("MCP_CONFIRM_SECRET", "test-secret");
    vi.stubEnv("MCP_DRY_RUN_PROFILE_IDS", "");
    vi.stubEnv("NEXT_PUBLIC_SITE_URL", "https://village.example.com");
    profileFindUnique.mockResolvedValue({
      businessName: "Maple Street Home Services",
      user: { firstName: "Avery", lastName: "Reyes" },
    });
    idemFindUnique.mockResolvedValue(null);
    idemCreate.mockResolvedValue({});
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("previews the exact quote text without sending", async () => {
    quoteFindFirst.mockResolvedValue(draftQuote());
    const body = payload(await prepareSend(ctx(), { kind: "quote", id: QUOTE_ID }));

    expect(body.summary).toMatch(/Nothing has been sent/);
    expect(body.preview.channels).toEqual(["text", "email"]);
    // Business first, the service and the total; no customer name.
    expect(body.preview.textMessage).toBe(
      "Maple Street Home Services sent you a quote for Spring cleanup: $200.00\nhttps://village.example.com/quotes/qtok",
    );
    expect(body.preview.textMessage.endsWith("https://village.example.com/quotes/qtok")).toBe(true);
    expect(body.confirmationToken).toEqual(expect.any(String));
    expect(sendQuoteForUser).not.toHaveBeenCalled();
  });

  it("confirm sends exactly the previewed text and channels", async () => {
    quoteFindFirst.mockResolvedValue(draftQuote());
    const preview = payload(
      await prepareSend(ctx(), { kind: "quote", id: QUOTE_ID, message: "Hi Sofia, quote below." }),
    );
    sendQuoteForUser.mockResolvedValue({ status: 200, body: { publicUrl: "/quotes/qtok" } });

    const c = ctx();
    const result = payload(await confirmSend(c, { confirmationToken: preview.confirmationToken }));

    expect(result.sent).toBe(true);
    expect(sendQuoteForUser).toHaveBeenCalledWith("user-a", QUOTE_ID, {
      conversationId: null,
      channels: ["sms", "email"],
      smsBody: preview.preview.textMessage,
    });
    expect(preview.preview.textMessage).toContain("Hi Sofia, quote below.");
    expect(c.audit).toEqual({ entityType: "quote", entityId: QUOTE_ID });
  });

  it("refuses to send when the quote changed after the preview", async () => {
    quoteFindFirst.mockResolvedValueOnce(draftQuote());
    const preview = payload(await prepareSend(ctx(), { kind: "quote", id: QUOTE_ID }));
    quoteFindFirst.mockResolvedValueOnce(draftQuote({ totalCents: 99900 }));

    const result = await confirmSend(ctx(), { confirmationToken: preview.confirmationToken });

    expect(result).toHaveProperty("isError", true);
    expect(payload(result).summary).toMatch(/changed since the preview/);
    expect(sendQuoteForUser).not.toHaveBeenCalled();
  });

  it("rejects a token from another business, a forged token, and an expired one", async () => {
    quoteFindFirst.mockResolvedValue(draftQuote());
    const preview = payload(await prepareSend(ctx(), { kind: "quote", id: QUOTE_ID }));

    const other = await confirmSend(ctx({ providerProfileId: "profile-b" }), {
      confirmationToken: preview.confirmationToken,
    });
    expect(other).toHaveProperty("isError", true);

    const [body] = String(preview.confirmationToken).split(".");
    const forged = await confirmSend(ctx(), { confirmationToken: `${body}.not-the-signature` });
    expect(forged).toHaveProperty("isError", true);

    const old = issueSendConfirmation(
      { providerProfileId: "profile-a", kind: "quote", id: QUOTE_ID, digest: "x" },
      Date.now() - 11 * 60 * 1000,
    );
    const expired = await confirmSend(ctx(), { confirmationToken: old.token });
    expect(payload(expired).summary).toMatch(/expired/);
    expect(sendQuoteForUser).not.toHaveBeenCalled();
  });

  it("replays the first result when confirm is retried", async () => {
    quoteFindFirst.mockResolvedValue(draftQuote());
    const preview = payload(await prepareSend(ctx(), { kind: "quote", id: QUOTE_ID }));
    const stored = {
      content: [{ type: "text", text: JSON.stringify({ summary: "Sent", sent: true }) }],
    };
    idemFindUnique.mockResolvedValue({ result: stored });
    // The key was already used: reserving it hits the unique constraint.
    idemCreate.mockRejectedValueOnce({ code: "P2002" });

    const result = payload(
      await confirmSend(ctx(), { confirmationToken: preview.confirmationToken }),
    );

    expect(sendQuoteForUser).not.toHaveBeenCalled();
    expect(result).toMatchObject({ replayed: true, sent: false, alreadySent: true });
    expect(result.summary).toMatch(/nothing new happened/);
  });

  it("needs a verified job address before a draft quote can be sent", async () => {
    quoteFindFirst.mockResolvedValue(draftQuote({ latitude: null, longitude: null }));
    const result = await prepareSend(ctx(), { kind: "quote", id: QUOTE_ID });
    expect(result).toHaveProperty("isError", true);
    expect(payload(result).summary).toMatch(/job address Village can find on the map/);
  });

  it("needs edit access", async () => {
    const result = await prepareSend(ctx({ scopes: ["village:read"] }), {
      kind: "quote",
      id: QUOTE_ID,
    });
    expect(result).toHaveProperty("isError", true);
    expect(quoteFindFirst).not.toHaveBeenCalled();
  });

  it("a reminder on a draft invoice sends the invoice instead of refusing", async () => {
    invoiceFindFirst.mockResolvedValue(sentInvoice({ status: "draft" }));
    const result = await prepareSend(ctx(), { kind: "payment_reminder", id: INVOICE_ID });
    expect(result).not.toHaveProperty("isError", true);
    const out = payload(result);
    expect(out.preview.kind).toBe("invoice");
    expect(out.preview.note).toContain("sending it is the reminder");
    // Links the owner is shown carry ?preview=1.
    expect(out.preview.link).toContain("?preview=1");
  });

  it("previews and sends a payment reminder with a stable comms key", async () => {
    invoiceFindFirst.mockResolvedValue(sentInvoice());
    const preview = payload(await prepareSend(ctx(), { kind: "payment_reminder", id: INVOICE_ID }));
    expect(preview.preview.textMessage).toBe(
      "Reminder from Avery: invoice VLG-0007 for $150.00 is still due. Pay now: https://village.example.com/invoices/itok",
    );
    expect(preview.preview.channels).toEqual(["text"]);

    sendInvoiceReminderForUser.mockResolvedValue({ status: 200, body: { reminded: true } });
    const result = payload(
      await confirmSend(ctx(), { confirmationToken: preview.confirmationToken }),
    );
    expect(result.sent).toBe(true);
    const claims = verifySendConfirmation(preview.confirmationToken, "profile-a");
    expect(claims.ok && claims.claims.n).toBeTruthy();
    expect(sendInvoiceReminderForUser).toHaveBeenCalledWith("user-a", INVOICE_ID, {
      idempotencyKey: `mcp-reminder:${claims.ok ? claims.claims.n : ""}`,
    });
  });

  // A plan visit being charged to the saved card went out as a
  // payable invoice. No preview, invoice or reminder, while it is charging.
  for (const autopayStatus of ["scheduled", "processing"]) {
    for (const kind of ["invoice", "payment_reminder"] as const) {
      it(`won't preview a ${kind} while autopay is ${autopayStatus}`, async () => {
        for (const status of ["draft", "sent"]) {
          invoiceFindFirst.mockResolvedValue(sentInvoice({ status, autopayStatus, paidAt: null }));
          const result = await prepareSend(ctx(), { kind, id: INVOICE_ID });
          expect(result).toHaveProperty("isError", true);
          expect(JSON.stringify(result)).toContain("card on file");
        }
        expect(sendInvoiceForUser).not.toHaveBeenCalled();
        expect(sendInvoiceReminderForUser).not.toHaveBeenCalled();
      });
    }
  }

  // Declined, next try days away: the invoice is payable and can go out.
  for (const kind of ["invoice", "payment_reminder"] as const) {
    it(`previews a ${kind} for a visit waiting to retry after a decline`, async () => {
      invoiceFindFirst.mockResolvedValue(
        sentInvoice({
          status: kind === "invoice" ? "draft" : "sent",
          paidAt: null,
          autopayStatus: "scheduled",
          autopayAttemptCount: 1,
          autopayLastDeclineCode: "insufficient_funds",
          autopayNextAttemptAt: new Date(Date.now() + 2 * 86_400_000),
        }),
      );
      const result = await prepareSend(ctx(), { kind, id: INVOICE_ID });
      expect(result).not.toHaveProperty("isError", true);
    });
  }

  it("a failed autopay charge can be sent as an invoice again", async () => {
    invoiceFindFirst.mockResolvedValue(sentInvoice({ status: "draft", autopayStatus: "failed" }));
    const result = await prepareSend(ctx(), { kind: "invoice", id: INVOICE_ID });
    expect(result).not.toHaveProperty("isError", true);
  });

  it("won't remind on a paid invoice", async () => {
    invoiceFindFirst.mockResolvedValue(sentInvoice({ status: "paid" }));
    const result = await prepareSend(ctx(), { kind: "payment_reminder", id: INVOICE_ID });
    expect(result).toHaveProperty("isError", true);
  });

  it("sends an invoice by email only when there is no phone", async () => {
    invoiceFindFirst.mockResolvedValue(
      sentInvoice({ status: "draft", customerPhone: null, customerEmail: "ben@example.com" }),
    );
    const preview = payload(await prepareSend(ctx(), { kind: "invoice", id: INVOICE_ID }));
    expect(preview.preview.channels).toEqual(["email"]);
    expect(preview.preview.textMessage).toBeUndefined();

    sendInvoiceForUser.mockResolvedValue({ status: 200, body: {} });
    await confirmSend(ctx(), { confirmationToken: preview.confirmationToken });
    expect(sendInvoiceForUser).toHaveBeenCalledWith("user-a", INVOICE_ID, {
      conversationId: null,
      channels: ["email"],
    });
  });

  it("surfaces the plan limit with an upgrade link", async () => {
    invoiceFindFirst.mockResolvedValue(sentInvoice({ status: "draft" }));
    const preview = payload(await prepareSend(ctx(), { kind: "invoice", id: INVOICE_ID }));
    sendInvoiceForUser.mockResolvedValue({
      status: 403,
      body: { error: "Monthly invoice limit reached", upgrade: { plan: "GROWTH" } },
    });
    const result = await confirmSend(ctx(), { confirmationToken: preview.confirmationToken });
    expect(result).toHaveProperty("isError", true);
    expect(payload(result).plansUrl).toBe("https://village.example.com/plans");
  });

  it("delivers nothing for the reviewer demo account", async () => {
    vi.stubEnv("MCP_DRY_RUN_PROFILE_IDS", "profile-x, profile-a");
    quoteFindFirst.mockResolvedValue(draftQuote());
    const preview = payload(await prepareSend(ctx(), { kind: "quote", id: QUOTE_ID }));
    expect(preview.demoAccount).toBe(true);

    const result = payload(
      await confirmSend(ctx(), { confirmationToken: preview.confirmationToken }),
    );
    expect(result.sent).toBe(false);
    expect(result.demoAccount).toBe(true);
    expect(sendQuoteForUser).not.toHaveBeenCalled();
  });
});
