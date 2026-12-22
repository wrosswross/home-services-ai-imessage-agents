import { Prisma } from "@prisma/client";

import type {
  ChannelDeliveryResult,
  DocumentDelivery,
} from "@/lib/inbox/document-delivery-result";
import { prisma } from "@/lib/prisma";

export type ReceiptDeliveryClaim =
  | { claimed: true; id: string }
  | { claimed: false; delivery: DocumentDelivery; completed: boolean };

const RECEIPT_DELIVERY_LEASE_MS = 30 * 60 * 1000;

export class ReceiptDeliveryInProgressError extends Error {
  constructor() {
    super("Receipt delivery is already processing");
    this.name = "ReceiptDeliveryInProgressError";
  }
}

function channelResult(
  status: string,
  reason: string | null,
): ChannelDeliveryResult {
  switch (status) {
    case "sent":
      return { status: "sent" };
    case "queued":
      return { status: "queued", ...(reason ? { reason } : {}) };
    case "failed":
      return { status: "failed", reason: reason ?? "delivery failed" };
    case "skipped":
      return { status: "skipped", reason: reason ?? "not attempted" };
    default:
      return {
        status: "skipped",
        reason: "receipt delivery is already processing",
      };
  }
}

/** Atomically reserve one delivery attempt for a stable payment transition. */
export async function claimReceiptDelivery(opts: {
  tenantId: string;
  invoiceId: string;
  paymentTransitionId: string;
}): Promise<ReceiptDeliveryClaim> {
  try {
    const created = await prisma.receiptDelivery.create({
      data: opts,
      select: { id: true },
    });
    return { claimed: true, id: created.id };
  } catch (error) {
    if (
      !(error instanceof Prisma.PrismaClientKnownRequestError) ||
      error.code !== "P2002"
    ) {
      throw error;
    }

    const existing = await prisma.receiptDelivery.findUniqueOrThrow({
      where: {
        tenantId_invoiceId_paymentTransitionId: opts,
      },
      select: {
        id: true,
        status: true,
        smsStatus: true,
        smsReason: true,
        emailStatus: true,
        emailReason: true,
        updatedAt: true,
      },
    });
    if (existing.status !== "completed") {
      const staleBefore = new Date(Date.now() - RECEIPT_DELIVERY_LEASE_MS);
      if (existing.updatedAt <= staleBefore) {
        const reclaimed = await prisma.receiptDelivery.updateMany({
          where: {
            id: existing.id,
            status: "processing",
            updatedAt: { lte: staleBefore },
          },
          data: {
            smsStatus: "pending",
            smsReason: null,
            emailStatus: "pending",
            emailReason: null,
            completedAt: null,
          },
        });
        if (reclaimed.count === 1) {
          return { claimed: true, id: existing.id };
        }
      }

      // Do not report an unfinished attempt as already sent. Throwing lets
      // Inngest retry after the active worker finishes or its lease expires.
      throw new ReceiptDeliveryInProgressError();
    }
    return {
      claimed: false,
      completed: true,
      delivery: {
        sms: channelResult(existing.smsStatus, existing.smsReason),
        email: channelResult(existing.emailStatus, existing.emailReason),
        smsThread: null,
      },
    };
  }
}

/** Persist the exact customer-facing outcome of both receipt channels. */
export async function completeReceiptDelivery(
  id: string,
  delivery: DocumentDelivery,
): Promise<void> {
  await prisma.receiptDelivery.update({
    where: { id },
    data: {
      status: "completed",
      smsStatus: delivery.sms.status,
      smsReason:
        "reason" in delivery.sms ? (delivery.sms.reason ?? null) : null,
      emailStatus: delivery.email.status,
      emailReason:
        "reason" in delivery.email ? (delivery.email.reason ?? null) : null,
      completedAt: new Date(),
    },
  });
}
