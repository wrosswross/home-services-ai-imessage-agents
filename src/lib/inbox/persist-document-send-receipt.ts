// Persist a typed receipt on a Needs You task after a real document send.
// Returns the receipt only when the task transition write succeeded.

import { deliveredSomewhere, type DocumentDelivery } from "@/lib/inbox/document-delivery-result";
import { buildReceiptFromDocumentDelivery } from "@/lib/inbox/document-delivery-receipt";
import { transitionInboxTaskWithReceipt } from "@/lib/inbox/task-lifecycle";
import type { InboxActionReceipt } from "@/lib/inbox/types";
import { logger } from "@/lib/logger";

export async function persistDocumentSendTaskReceipt(input: {
  tenantId: string;
  taskId: string;
  kind: "quote" | "invoice";
  entityId: string;
  customerName: string;
  totalCents: number;
  delivery: DocumentDelivery;
}): Promise<InboxActionReceipt | null> {
  if (!deliveredSomewhere(input.delivery)) return null;

  const receipt = buildReceiptFromDocumentDelivery({
    recipient: input.customerName,
    amountCents: input.totalCents,
    entityKind: input.kind,
    entityId: input.entityId,
    delivery: input.delivery,
  });

  const result = await transitionInboxTaskWithReceipt({
    tenantId: input.tenantId,
    taskId: input.taskId,
    nextStatus: "awaiting_outcome",
    receipt,
    body:
      input.kind === "quote"
        ? "Quote sent to the customer."
        : "Invoice sent to the customer.",
    extraMetadata: {
      completionTool: input.kind === "quote" ? "send_quote" : "send_invoice",
      entityKind: input.kind,
      entityId: input.entityId,
    },
  });

  if (!result.ok) {
    logger.warn("inbox.send_document.receipt_persist_failed", {
      tenantId: input.tenantId,
      taskId: input.taskId,
      kind: input.kind,
      reason: result.reason,
    });
    return null;
  }

  return receipt;
}
