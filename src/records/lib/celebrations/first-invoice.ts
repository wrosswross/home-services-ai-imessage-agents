import { prisma } from "@/records/lib/prisma";

export async function getFirstInvoiceSentCelebration(invoiceId: string, providerProfileId: string) {
  const invoice = await prisma.invoice.findFirst({
    where: {
      id: invoiceId,
      providerProfileId,
      sentAt: { not: null },
    },
    select: {
      id: true,
      customerName: true,
      totalCents: true,
      sentAt: true,
    },
  });
  if (!invoice?.sentAt) return null;

  const earliest = await prisma.invoice.findFirst({
    where: { providerProfileId, sentAt: { not: null } },
    orderBy: [{ sentAt: "asc" }, { id: "asc" }],
    select: { id: true },
  });

  if (earliest?.id !== invoice.id) return null;
  return {
    kind: "first_invoice" as const,
    customerName: invoice.customerName,
    amountCents: invoice.totalCents,
  };
}
