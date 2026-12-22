import { prisma } from "@/lib/prisma";
import {
  toReceiptDeliveryAttemptView,
  type ReceiptDeliveryAttemptView,
} from "@/lib/inbox/receipt-delivery-status";

const RECEIPT_SELECT = {
  id: true,
  invoiceId: true,
  paymentTransitionId: true,
  status: true,
  smsStatus: true,
  smsReason: true,
  emailStatus: true,
  emailReason: true,
  completedAt: true,
  createdAt: true,
  updatedAt: true,
} as const;

/** Latest receipt attempt for a tenant-scoped invoice, if any. */
export async function getLatestReceiptDelivery(
  tenantId: string,
  invoiceId: string,
): Promise<ReceiptDeliveryAttemptView | null> {
  const row = await prisma.receiptDelivery.findFirst({
    where: { tenantId, invoiceId },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    select: RECEIPT_SELECT,
  });
  return row ? toReceiptDeliveryAttemptView(row) : null;
}

/** One receipt attempt keyed by Village/comms payment transition id. */
export async function getReceiptDeliveryByTransition(
  tenantId: string,
  invoiceId: string,
  paymentTransitionId: string,
): Promise<ReceiptDeliveryAttemptView | null> {
  const row = await prisma.receiptDelivery.findUnique({
    where: {
      tenantId_invoiceId_paymentTransitionId: {
        tenantId,
        invoiceId,
        paymentTransitionId,
      },
    },
    select: RECEIPT_SELECT,
  });
  return row ? toReceiptDeliveryAttemptView(row) : null;
}
