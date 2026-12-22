import { beforeEach, describe, expect, it, vi } from "vitest";

const mockSendInvoiceDocument = vi.hoisted(() => vi.fn());
const mockGetByTransition = vi.hoisted(() => vi.fn());

vi.mock("@/lib/inbox/send-document", () => ({
  sendInvoiceDocument: mockSendInvoiceDocument,
}));

vi.mock("@/lib/inbox/receipt-delivery-queries", () => ({
  getReceiptDeliveryByTransition: mockGetByTransition,
}));

import { ReceiptDeliveryInProgressError } from "@/lib/inbox/receipt-delivery-idempotency";
import {
  ReceiptResendInProgressError,
  resendInvoiceReceipt,
} from "@/lib/inbox/receipt-delivery-resend";

const TENANT = "22222222-2222-4222-8222-222222222222";
const INVOICE = "11111111-1111-4111-8111-111111111111";

describe("resendInvoiceReceipt", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("sends through the receipt transition keyed by attemptId", async () => {
    mockSendInvoiceDocument.mockResolvedValue({
      token: "tok",
      publicUrl: "https://example.test/i/tok",
      totalCents: 5000,
      status: "paid",
      customerName: "Pat",
      delivery: {
        sms: { status: "sent" },
        email: { status: "skipped", reason: "no email on file" },
        smsThread: null,
      },
      alreadySent: false,
    });
    mockGetByTransition.mockResolvedValue({
      id: "33333333-3333-4333-8333-333333333333",
      invoiceId: INVOICE,
      paymentTransitionId: "resend:click-9",
      status: "completed",
      outcome: "sent",
      channels: {
        sms: { status: "sent", reason: null },
        email: { status: "skipped", reason: "no email on file" },
      },
      completedAt: "2026-08-31T12:00:00.000Z",
      createdAt: "2026-08-31T11:59:00.000Z",
      updatedAt: "2026-08-31T12:00:00.000Z",
    });

    const result = await resendInvoiceReceipt({
      tenantId: TENANT,
      invoiceId: INVOICE,
      attemptId: "click-9",
    });

    expect(mockSendInvoiceDocument).toHaveBeenCalledWith(TENANT, INVOICE, null, {
      receiptTransitionId: "resend:click-9",
    });
    expect(result).toMatchObject({
      paymentTransitionId: "resend:click-9",
      outcome: "sent",
      duplicateAttempt: false,
      alreadySent: false,
    });
  });

  it("marks duplicateAttempt when the same transition already completed", async () => {
    mockSendInvoiceDocument.mockResolvedValue({
      token: "tok",
      publicUrl: "https://example.test/i/tok",
      totalCents: 5000,
      status: "paid",
      customerName: "Pat",
      delivery: {
        sms: { status: "sent" },
        email: { status: "sent" },
        smsThread: null,
      },
      alreadySent: true,
    });
    mockGetByTransition.mockResolvedValue({
      outcome: "sent",
      paymentTransitionId: "resend:click-9",
    });

    const result = await resendInvoiceReceipt({
      tenantId: TENANT,
      invoiceId: INVOICE,
      attemptId: "resend:click-9",
    });

    expect(result.duplicateAttempt).toBe(true);
    expect(result.alreadySent).toBe(true);
    expect(mockSendInvoiceDocument).toHaveBeenCalledWith(TENANT, INVOICE, null, {
      receiptTransitionId: "resend:click-9",
    });
  });

  it("maps an in-progress claim to ReceiptResendInProgressError", async () => {
    mockSendInvoiceDocument.mockRejectedValue(new ReceiptDeliveryInProgressError());

    await expect(
      resendInvoiceReceipt({
        tenantId: TENANT,
        invoiceId: INVOICE,
        attemptId: "click-busy",
      }),
    ).rejects.toBeInstanceOf(ReceiptResendInProgressError);
  });
});
