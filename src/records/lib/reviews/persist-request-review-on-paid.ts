import { prisma } from "@/records/lib/prisma";
import { providerCanRequestReviews } from "./review-plan";

export function parseRequestReviewOnPaid(raw: unknown): boolean | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const value = (raw as { requestReviewOnPaid?: unknown }).requestReviewOnPaid;
  return typeof value === "boolean" ? value : undefined;
}

export async function persistRequestReviewOnPaid(
  invoiceId: string,
  requestReviewOnPaid: boolean | undefined,
): Promise<void> {
  if (requestReviewOnPaid === undefined) return;
  let value = requestReviewOnPaid;
  if (value) {
    const invoice = await prisma.invoice.findUnique({
      where: { id: invoiceId },
      select: { providerProfileId: true },
    });
    value = invoice ? await providerCanRequestReviews(invoice.providerProfileId) : false;
  }
  await prisma.invoice.update({
    where: { id: invoiceId },
    data: { requestReviewOnPaid: value },
  });
}
