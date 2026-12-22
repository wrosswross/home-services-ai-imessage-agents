// Connector tools that change a job or invoice after it exists, through the
// same functions Vinny uses. None of them message the customer.
import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  updateJobForTenant: vi.fn(),
  cancelJobForProvider: vi.fn(),
  voidInvoiceForTenant: vi.fn(),
  markInvoicePaidForTenant: vi.fn(),
  patchInvoiceForTenant: vi.fn(),
  setPaymentNoteForTenant: vi.fn(),
}));

vi.mock("@/records/lib/prisma", () => ({
  prisma: {
    mcpIdempotencyKey: { findUnique: vi.fn(async () => null), create: vi.fn(), update: vi.fn(), delete: vi.fn() },
    providerProfile: { findUnique: vi.fn(async () => ({ timezone: "America/New_York" })) },
  },
}));
vi.mock("@/records/lib/internal-comms/jobs", () => ({ updateJobForTenant: m.updateJobForTenant }));
vi.mock("@/records/lib/jobs/cancel-job", () => ({ cancelJobForProvider: m.cancelJobForProvider }));
vi.mock("@/records/lib/internal-comms/invoices", () => ({
  voidInvoiceForTenant: m.voidInvoiceForTenant,
  markInvoicePaidForTenant: m.markInvoicePaidForTenant,
  patchInvoiceForTenant: m.patchInvoiceForTenant,
}));
vi.mock("@/records/lib/internal-comms/payment-note", () => ({ setPaymentNoteForTenant: m.setPaymentNoteForTenant }));
vi.mock("@/records/lib/site-url", () => ({ getSiteUrl: () => "https://village.example.com" }));

import { invoiceReminderText } from "@/records/lib/invoices/send";
import {
  cancelJob,
  editInvoice,
  recordPayment,
  setPaymentNote,
  updateJob,
  voidInvoice,
} from "@/records/lib/mcp/tools/record-tools";

const JOB = "9b8a7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d";
const INV = "3f0c2f5e-6d6b-4a59-9a3a-1f2e3d4c5b6a";

const ctx = () =>
  ({
    providerProfileId: "profile-a",
    userId: "user-a",
    stytchUserId: "s",
    scopes: ["village:read", "village:write"],
    grantId: "g",
    clientId: "c",
    clientName: "Claude",
    timezone: "America/New_York",
  }) as never;

const payload = (r: { content: { text: string }[] }) => JSON.parse(r.content[0]?.text ?? "{}");
const ok = (body: Record<string, unknown>, status = 200) => ({ status, body: { contractVersion: 1, ok: true, ...body } });

beforeEach(() => vi.clearAllMocks());

describe("update_job", () => {
  it("moves a job through the shared update and tells Claude the customer wasn't told", async () => {
    m.updateJobForTenant.mockResolvedValue(ok({ changed: ["scheduledAt"], before: {}, after: {}, calendarVisible: true }));
    const out = payload(await updateJob(ctx(), { jobId: JOB, date: "2026-11-18", startTime: "11:00" }));
    expect(m.updateJobForTenant).toHaveBeenCalledWith(
      expect.objectContaining({ providerProfileId: "profile-a" }),
      JOB,
      { scheduledAt: "2026-11-18T11:00:00.000Z" },
    );
    expect(out).toMatchObject({ changed: ["scheduledAt"], customerNotified: false });
  });

  it("a time the customer picked needs their agreement first", async () => {
    m.updateJobForTenant.mockResolvedValue({ status: 409, body: { code: "fixed_time_locked", error: "The customer picked this time." } });
    const result = await updateJob(ctx(), { jobId: JOB, date: "2026-11-18", startTime: "11:00" });
    expect("isError" in result && result.isError).toBe(true);
    expect(payload(result).summary).toContain("customerAgreed: true");
  });

  it("needs both date and time to move", async () => {
    const result = await updateJob(ctx(), { jobId: JOB, date: "2026-11-18" });
    expect("isError" in result && result.isError).toBe(true);
    expect(m.updateJobForTenant).not.toHaveBeenCalled();
  });
});

describe("cancel_job", () => {
  it("cancels without telling the customer", async () => {
    m.cancelJobForProvider.mockResolvedValue({ ok: true, alreadyCancelled: false, customerNotified: false });
    const out = payload(await cancelJob(ctx(), { jobId: JOB }));
    expect(m.cancelJobForProvider).toHaveBeenCalledWith("profile-a", JOB, { notifyCustomer: false });
    expect(out).toMatchObject({ cancelled: true, customerNotified: false });
  });

  it("a finished job can't be cancelled", async () => {
    m.cancelJobForProvider.mockResolvedValue({ ok: false, status: 409, error: "This job is already done, so it can't be cancelled." });
    const result = await cancelJob(ctx(), { jobId: JOB });
    expect("isError" in result && result.isError).toBe(true);
  });
});

describe("invoices", () => {
  it("void_invoice goes through the shared void, labelled as Claude", async () => {
    m.voidInvoiceForTenant.mockResolvedValue(ok({ voided: true, invoice: { id: INV, status: "cancelled" } }));
    const out = payload(await voidInvoice(ctx(), { invoiceId: INV, reason: "duplicate of VLG-0034" }));
    expect(m.voidInvoiceForTenant).toHaveBeenCalledWith(
      expect.objectContaining({ providerProfileId: "profile-a" }),
      INV,
      { reason: "duplicate of VLG-0034" },
      { draftedVia: "Claude" },
    );
    expect(out.summary).toContain("withdrawn");
  });

  it("record_payment marks a draft paid without sending it", async () => {
    m.markInvoicePaidForTenant.mockResolvedValue(ok({ invoice: { id: INV, status: "paid" } }));
    const out = payload(await recordPayment(ctx(), { invoiceId: INV, tipCents: 6000, paymentMethod: "cash" }));
    // No receipt goes out from here, and Claude is not told one did.
    expect(out.summary).toContain("Nothing was sent to the customer");
    expect(out.summary).not.toMatch(/receipt/i);
    expect(m.markInvoicePaidForTenant).toHaveBeenCalledWith(expect.anything(), {
      invoiceId: INV,
      recordOnDraft: true,
      tipCents: 6000,
      paymentMethod: "cash",
    });
  });

  it("a sent invoice is edited in place: same number and link, nothing re-sent", async () => {
    m.patchInvoiceForTenant.mockResolvedValue(ok({ changed: ["lineItems"], invoice: { id: INV, status: "sent" } }));
    const out = payload(
      await editInvoice(ctx(), INV, { lineItems: [{ name: "Gutters", unitPriceCents: 9500, quantity: 1 }] }),
    );
    expect(out.summary).toContain("Same number and link; nothing was re-sent");
  });

  it("set_payment_note saves through Village", async () => {
    m.setPaymentNoteForTenant.mockResolvedValue(ok({ note: "Venmo @tobin", cardPaymentsReady: false }));
    const out = payload(await setPaymentNote(ctx(), { note: "Venmo @tobin" }));
    expect(out.note).toBe("Venmo @tobin");
  });
});

describe("reminder text", () => {
  const base = { firstName: "Tobin", invoiceNumber: "VLG-0035", totalCents: 15000, token: "tok" };

  it("with card payments, the link is where they pay", () => {
    expect(invoiceReminderText({ ...base, payment: { cardPaymentsReady: true, note: null } })).toContain("Pay now: ");
  });

  it("without card payments, the owner's note and no Pay link", () => {
    const text = invoiceReminderText({ ...base, payment: { cardPaymentsReady: false, note: "Venmo @tobin" } });
    expect(text).toContain("How to pay: Venmo @tobin.");
    expect(text).not.toContain("Pay now");
    expect(text).toContain("Details: ");
  });
});
