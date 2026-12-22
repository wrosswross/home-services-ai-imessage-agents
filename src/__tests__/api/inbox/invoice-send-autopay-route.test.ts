import { beforeEach, describe, expect, it, vi } from "vitest";

import { AutopayChargePendingError, isAutopayChargePending } from "@/lib/sending/not-sendable";

const m = vi.hoisted(() => ({ sendInvoiceDocument: vi.fn() }));
vi.mock("@/lib/inbox/api-handler", () => ({
  requireInboxTenant: () => ({ tenantId: "22222222-2222-4222-8222-222222222222" }),
}));
vi.mock("@/lib/inbox/send-document", () => ({ sendInvoiceDocument: m.sendInvoiceDocument }));
vi.mock("@/lib/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import { POST } from "@/app/api/inbox/invoices/[id]/send/route";

const INVOICE = "11111111-1111-4111-8111-111111111111";

// An autopay visit was sent as a payable invoice. Every send
// (Village's app, Needs You, Vinny) comes through markInvoiceSent, which
// now refuses it; the route answers 409 with plain owner copy.
describe("POST /api/inbox/invoices/[id]/send while autopay is charging the card", () => {
  beforeEach(() => m.sendInvoiceDocument.mockReset());

  it("answers 409 with the reason, not a 500", async () => {
    m.sendInvoiceDocument.mockRejectedValueOnce(new AutopayChargePendingError());
    const res = await POST(new Request("http://x", { method: "POST", body: "{}" }), {
      params: Promise.resolve({ id: INVOICE }),
    });
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({
      reason: "autopay_pending",
      error: expect.stringContaining("card on file"),
    });
  });
});

// No retry columns: a first queued attempt (the shape before a decline).
const row = (r: { status: string; paid_at: Date | null; autopay_status: string | null }) => ({
  ...r,
  autopay_attempt_count: 0,
  autopay_next_attempt_at: null,
  autopay_last_decline_code: null,
});

describe("isAutopayChargePending", () => {
  it("is true while the saved card is queued or being charged", () => {
    expect(isAutopayChargePending(row({ status: "draft", paid_at: null, autopay_status: "scheduled" }))).toBe(true);
    expect(isAutopayChargePending(row({ status: "sent", paid_at: null, autopay_status: "processing" }))).toBe(true);
  });

  it("is false once paid (the receipt path) or when no charge is coming", () => {
    expect(isAutopayChargePending(row({ status: "paid", paid_at: new Date(), autopay_status: "succeeded" }))).toBe(false);
    expect(isAutopayChargePending(row({ status: "draft", paid_at: new Date(), autopay_status: "processing" }))).toBe(false);
    expect(isAutopayChargePending(row({ status: "cancelled", paid_at: null, autopay_status: "scheduled" }))).toBe(false);
    for (const autopay_status of ["none", "failed", "needs_action", null]) {
      expect(isAutopayChargePending(row({ status: "sent", paid_at: null, autopay_status }))).toBe(false);
    }
  });
});
