// Counsel's autopay terms promise "a text or email each time my card is
// charged, and a receipt". When an automatic charge's receipt reaches nobody
// (no number or email on file, opted out, both channels failed), the owner
// gets a Needs You item to reach the customer another way. Kind "review"
// (the owner's own follow-up, no customer quick action): no new task kind.

import { recordTaskEvent } from "@/lib/inbox/task-events";
import { logger } from "@/lib/logger";
import { prisma } from "@/lib/prisma";

export type UndeliveredChargeReceipt = {
  tenantId: string;
  invoiceId: string;
  invoiceNumber: string;
  customerName: string;
  formattedTotal: string;
  /** The customer's provider-tenant thread when there is one. */
  conversationId: string | null;
  smsReason: string;
  emailReason: string;
};

/** One Needs You item per invoice; fail-soft, never blocks the receipt worker. */
export async function fileUndeliveredChargeReceipt(
  input: UndeliveredChargeReceipt,
): Promise<{ taskId: string } | null> {
  const key = `charge-receipt-undelivered:${input.invoiceId}`;
  try {
    const existing = await prisma.inboxTask.findFirst({
      where: {
        tenantId: input.tenantId,
        kind: "review",
        metadata: { path: ["chargeReceiptKey"], equals: key },
      },
      select: { id: true },
    });
    if (existing) return { taskId: existing.id };

    const conversationId =
      input.conversationId ??
      (
        await prisma.conversation.findFirst({
          where: { tenantId: input.tenantId, mode: "provider_dm", active: true },
          orderBy: { lastInboundAt: "desc" },
          select: { id: true },
        })
      )?.id ??
      null;
    if (!conversationId) {
      logger.error("inbox.charge_receipt_undelivered.no_thread", {
        tenantId: input.tenantId,
        invoiceId: input.invoiceId,
      });
      return null;
    }

    const preview =
      `The card was charged ${input.formattedTotal} for invoice ${input.invoiceNumber}, ` +
      `but the receipt didn't reach ${input.customerName} by text or email ` +
      `(text: ${input.smsReason}; email: ${input.emailReason}). Send it another way.`;
    const task = await prisma.inboxTask.create({
      data: {
        tenantId: input.tenantId,
        kind: "review",
        status: "open",
        title: `Card receipt didn't reach ${input.customerName}`.slice(0, 200),
        preview: preview.slice(0, 500),
        referencedConversationId: conversationId,
        metadata: {
          chargeReceiptKey: key,
          invoiceId: input.invoiceId,
          entityKind: "invoice",
          entityId: input.invoiceId,
          customerName: input.customerName,
        },
      },
      select: { id: true },
    });
    await recordTaskEvent({
      tenantId: input.tenantId,
      taskId: task.id,
      kind: "external_outcome",
      body: preview,
      metadata: { chargeReceiptKey: key },
    });
    return { taskId: task.id };
  } catch (err) {
    logger.error("inbox.charge_receipt_undelivered.task_failed", {
      tenantId: input.tenantId,
      invoiceId: input.invoiceId,
      error: err instanceof Error ? err.message : String(err),
    });
    return null;
  }
}
