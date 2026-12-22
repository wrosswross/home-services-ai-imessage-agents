import "server-only";

import { prisma } from "@/records/lib/prisma";

/**
 * A paid invoice clears its plan's past_due once no other invoice on the plan
 * is still failed. A plan the owner (or the pause setting) paused stays paused.
 */
export async function clearPastDueAfterPayment(invoiceId: string): Promise<boolean> {
  const invoice = await prisma.invoice.findUnique({
    where: { id: invoiceId },
    select: { status: true, serviceAgreementId: true },
  });
  if (!invoice?.serviceAgreementId || invoice.status !== "paid") return false;
  const stillFailed = await prisma.invoice.count({
    where: {
      serviceAgreementId: invoice.serviceAgreementId,
      id: { not: invoiceId },
      status: { notIn: ["paid", "cancelled"] },
      autopayStatus: { in: ["failed", "needs_action"] },
    },
  });
  if (stillFailed > 0) return false;
  const moved = await prisma.serviceAgreement.updateMany({
    where: { id: invoice.serviceAgreementId, status: "past_due" },
    data: { status: "active" },
  });
  return moved.count === 1;
}
