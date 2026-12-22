import { beforeEach, describe, expect, it, vi } from "vitest";

const { findFirst, findUnique } = vi.hoisted(() => ({
  findFirst: vi.fn(),
  findUnique: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    receiptDelivery: { findFirst, findUnique },
  },
}));

import {
  getLatestReceiptDelivery,
  getReceiptDeliveryByTransition,
} from "@/lib/inbox/receipt-delivery-queries";

const TENANT = "22222222-2222-4222-8222-222222222222";
const INVOICE = "11111111-1111-4111-8111-111111111111";

describe("receipt delivery queries", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("returns null when no latest row exists", async () => {
    findFirst.mockResolvedValue(null);
    await expect(getLatestReceiptDelivery(TENANT, INVOICE)).resolves.toBeNull();
  });

  it("maps the latest row including pending outcome", async () => {
    findFirst.mockResolvedValue({
      id: "33333333-3333-4333-8333-333333333333",
      invoiceId: INVOICE,
      paymentTransitionId: "paid-v1",
      status: "processing",
      smsStatus: "pending",
      smsReason: null,
      emailStatus: "pending",
      emailReason: null,
      completedAt: null,
      createdAt: new Date("2026-08-31T11:59:00.000Z"),
      updatedAt: new Date("2026-08-31T11:59:30.000Z"),
    });

    await expect(getLatestReceiptDelivery(TENANT, INVOICE)).resolves.toMatchObject({
      outcome: "pending",
      paymentTransitionId: "paid-v1",
      channels: {
        sms: { status: "pending", reason: null },
        email: { status: "pending", reason: null },
      },
    });
    expect(findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { tenantId: TENANT, invoiceId: INVOICE },
      }),
    );
  });

  it("loads a specific transition for skipped_by_preference", async () => {
    findUnique.mockResolvedValue({
      id: "33333333-3333-4333-8333-333333333333",
      invoiceId: INVOICE,
      paymentTransitionId: "paid-v1",
      status: "completed",
      smsStatus: "skipped",
      smsReason: "payment receipts disabled",
      emailStatus: "skipped",
      emailReason: "payment receipts disabled",
      completedAt: new Date("2026-08-31T12:00:00.000Z"),
      createdAt: new Date("2026-08-31T11:59:00.000Z"),
      updatedAt: new Date("2026-08-31T12:00:00.000Z"),
    });

    await expect(
      getReceiptDeliveryByTransition(TENANT, INVOICE, "paid-v1"),
    ).resolves.toMatchObject({
      outcome: "skipped_by_preference",
    });
  });
});
