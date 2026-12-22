import { Prisma } from "@prisma/client";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { create, findUniqueOrThrow, update, updateMany } = vi.hoisted(() => ({
  create: vi.fn(),
  findUniqueOrThrow: vi.fn(),
  update: vi.fn(),
  updateMany: vi.fn(),
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    receiptDelivery: { create, findUniqueOrThrow, update, updateMany },
  },
}));

import {
  claimReceiptDelivery,
  completeReceiptDelivery,
  ReceiptDeliveryInProgressError,
} from "@/lib/inbox/receipt-delivery-idempotency";

const key = {
  tenantId: "22222222-2222-4222-8222-222222222222",
  invoiceId: "11111111-1111-4111-8111-111111111111",
  paymentTransitionId: "2026-08-24T14:00:00.000Z",
};

describe("receipt delivery idempotency", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("atomically claims a new payment transition", async () => {
    create.mockResolvedValue({ id: "33333333-3333-4333-8333-333333333333" });

    await expect(claimReceiptDelivery(key)).resolves.toEqual({
      claimed: true,
      id: "33333333-3333-4333-8333-333333333333",
    });
  });

  it("returns recorded channel outcomes after a duplicate claim", async () => {
    create.mockRejectedValue(
      new Prisma.PrismaClientKnownRequestError("duplicate", {
        code: "P2002",
        clientVersion: "6.0.0",
      }),
    );
    findUniqueOrThrow.mockResolvedValue({
      id: "33333333-3333-4333-8333-333333333333",
      status: "completed",
      smsStatus: "sent",
      smsReason: null,
      emailStatus: "skipped",
      emailReason: "no email on file",
      updatedAt: new Date(),
    });

    await expect(claimReceiptDelivery(key)).resolves.toEqual({
      claimed: false,
      completed: true,
      delivery: {
        sms: { status: "sent" },
        email: { status: "skipped", reason: "no email on file" },
        smsThread: null,
      },
    });
  });

  it("does not report an active claim as already sent", async () => {
    create.mockRejectedValue(
      new Prisma.PrismaClientKnownRequestError("duplicate", {
        code: "P2002",
        clientVersion: "6.0.0",
      }),
    );
    findUniqueOrThrow.mockResolvedValue({
      id: "33333333-3333-4333-8333-333333333333",
      status: "processing",
      smsStatus: "pending",
      smsReason: null,
      emailStatus: "pending",
      emailReason: null,
      updatedAt: new Date(),
    });

    await expect(claimReceiptDelivery(key)).rejects.toBeInstanceOf(
      ReceiptDeliveryInProgressError,
    );
  });

  it("reclaims a processing attempt after its lease expires", async () => {
    create.mockRejectedValue(
      new Prisma.PrismaClientKnownRequestError("duplicate", {
        code: "P2002",
        clientVersion: "6.0.0",
      }),
    );
    findUniqueOrThrow.mockResolvedValue({
      id: "33333333-3333-4333-8333-333333333333",
      status: "processing",
      smsStatus: "pending",
      smsReason: null,
      emailStatus: "pending",
      emailReason: null,
      updatedAt: new Date(Date.now() - 31 * 60 * 1000),
    });
    updateMany.mockResolvedValue({ count: 1 });

    await expect(claimReceiptDelivery(key)).resolves.toEqual({
      claimed: true,
      id: "33333333-3333-4333-8333-333333333333",
    });
  });

  it("persists sent, skipped, and failed channel details", async () => {
    update.mockResolvedValue({});

    await completeReceiptDelivery("delivery-1", {
      sms: { status: "failed", reason: "sms_suppressed" },
      email: { status: "queued", reason: "quiet hours" },
      smsThread: null,
    });

    expect(update).toHaveBeenCalledWith({
      where: { id: "delivery-1" },
      data: expect.objectContaining({
        status: "completed",
        smsStatus: "failed",
        smsReason: "sms_suppressed",
        emailStatus: "queued",
        emailReason: "quiet hours",
        completedAt: expect.any(Date),
      }),
    });
  });
});
