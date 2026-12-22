import { describe, expect, it } from "vitest";

import {
  deriveReceiptDeliveryOutcome,
  receiptResendTransitionId,
  toReceiptDeliveryAttemptView,
} from "@/lib/inbox/receipt-delivery-status";

describe("deriveReceiptDeliveryOutcome", () => {
  it("maps processing rows to pending", () => {
    expect(
      deriveReceiptDeliveryOutcome({
        status: "processing",
        smsStatus: "pending",
        smsReason: null,
        emailStatus: "pending",
        emailReason: null,
      }),
    ).toBe("pending");
  });

  it("maps a completed channel send to sent", () => {
    expect(
      deriveReceiptDeliveryOutcome({
        status: "completed",
        smsStatus: "sent",
        smsReason: null,
        emailStatus: "skipped",
        emailReason: "no email on file",
      }),
    ).toBe("sent");
  });

  it("maps queued email as sent for field-ops confirmation", () => {
    expect(
      deriveReceiptDeliveryOutcome({
        status: "completed",
        smsStatus: "skipped",
        smsReason: "no phone",
        emailStatus: "queued",
        emailReason: "quiet hours",
      }),
    ).toBe("sent");
  });

  it("maps preference skips to skipped_by_preference", () => {
    expect(
      deriveReceiptDeliveryOutcome({
        status: "completed",
        smsStatus: "skipped",
        smsReason: "payment receipts disabled",
        emailStatus: "skipped",
        emailReason: "payment receipts disabled",
      }),
    ).toBe("skipped_by_preference");

    expect(
      deriveReceiptDeliveryOutcome({
        status: "completed",
        smsStatus: "skipped",
        smsReason: "proactive customer messages paused",
        emailStatus: "skipped",
        emailReason: "proactive customer messages paused",
      }),
    ).toBe("skipped_by_preference");
  });

  it("maps failed or non-preference skips to failed", () => {
    expect(
      deriveReceiptDeliveryOutcome({
        status: "completed",
        smsStatus: "failed",
        smsReason: "sms_suppressed",
        emailStatus: "failed",
        emailReason: "email provider error",
      }),
    ).toBe("failed");

    expect(
      deriveReceiptDeliveryOutcome({
        status: "completed",
        smsStatus: "skipped",
        smsReason: "no phone",
        emailStatus: "skipped",
        emailReason: "no email on file",
      }),
    ).toBe("failed");
  });
});

describe("receiptResendTransitionId", () => {
  it("prefixes attempt ids and preserves an explicit resend prefix", () => {
    expect(receiptResendTransitionId("abc-123")).toBe("resend:abc-123");
    expect(receiptResendTransitionId("resend:abc-123")).toBe("resend:abc-123");
  });
});

describe("toReceiptDeliveryAttemptView", () => {
  it("serializes timestamps and derived outcome", () => {
    const view = toReceiptDeliveryAttemptView({
      id: "33333333-3333-4333-8333-333333333333",
      invoiceId: "11111111-1111-4111-8111-111111111111",
      paymentTransitionId: "paid-v1",
      status: "completed",
      smsStatus: "sent",
      smsReason: null,
      emailStatus: "skipped",
      emailReason: "no email on file",
      completedAt: new Date("2026-08-31T12:00:00.000Z"),
      createdAt: new Date("2026-08-31T11:59:00.000Z"),
      updatedAt: new Date("2026-08-31T12:00:00.000Z"),
    });

    expect(view).toMatchObject({
      outcome: "sent",
      paymentTransitionId: "paid-v1",
      completedAt: "2026-08-31T12:00:00.000Z",
      channels: {
        sms: { status: "sent", reason: null },
        email: { status: "skipped", reason: "no email on file" },
      },
    });
  });
});
