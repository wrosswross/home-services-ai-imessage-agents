// Apply a Blooio delivery-status webhook to TransportLedger + Message.
// Carrier failure also triggers a provider_dm correction (once).

import type { MessageStatus, TransportDeliveryStatus } from "@prisma/client";

import { correctFailedSend } from "@/lib/delivery/correct-failed-send";
import { logger } from "@/lib/logger";
import { prisma } from "@/lib/prisma";

export type BlooioDeliveryEventName =
  | "message.queued"
  | "message.sent"
  | "message.delivered"
  | "message.failed"
  | "message.read";

export type ReconcileBlooioStatusInput = {
  event: BlooioDeliveryEventName;
  messageId: string;
  failureReason?: string | null;
  occurredAt?: Date | null;
};

function ledgerStatusFor(
  event: BlooioDeliveryEventName,
): TransportDeliveryStatus | null {
  switch (event) {
    case "message.queued":
    case "message.sent":
      // Still not handset delivery: keep/return to accepted.
      return "accepted";
    case "message.delivered":
    case "message.read":
      return "delivered";
    case "message.failed":
      return "failed";
    default:
      return null;
  }
}

function messageStatusFor(event: BlooioDeliveryEventName): MessageStatus | null {
  switch (event) {
    case "message.queued":
      return "queued";
    case "message.sent":
      return "sent";
    case "message.delivered":
    case "message.read":
      return "delivered";
    case "message.failed":
      return "failed";
    default:
      return null;
  }
}

/** Failure codes that do not reliably mean the text never arrived. */
export function isUnreliableBlooioFailure(reason: string | null): boolean {
  return (reason ?? "").toLowerCase().includes("device_send_error");
}

export async function reconcileBlooioStatus(
  input: ReconcileBlooioStatusInput,
): Promise<{ updated: number; corrected: boolean }> {
  const externalId = input.messageId.trim();
  if (!externalId) {
    return { updated: 0, corrected: false };
  }

  const ledgerStatus = ledgerStatusFor(input.event);
  const messageStatus = messageStatusFor(input.event);
  if (!ledgerStatus || !messageStatus) {
    return { updated: 0, corrected: false };
  }

  const failureReason =
    input.event === "message.failed"
      ? (input.failureReason?.trim() || "delivery_failed")
      : null;
  const deliveredAt =
    ledgerStatus === "delivered" ? (input.occurredAt ?? new Date()) : null;

  const ledgers = await prisma.transportLedger.findMany({
    where: { externalId, provider: "blooio" },
    select: {
      id: true,
      tenantId: true,
      messageId: true,
      status: true,
    },
  });

  // Also update Message rows keyed by blooioMessageSid when ledger has no link.
  const message = await prisma.message.findFirst({
    where: { blooioMessageSid: externalId },
    select: {
      id: true,
      conversationId: true,
      body: true,
      status: true,
      conversation: { select: { tenantId: true, mode: true } },
    },
  });

  let updated = 0;

  for (const row of ledgers) {
    // Do not regress a terminal failed/delivered state on a later queued/sent event.
    if (
      (row.status === "delivered" || row.status === "failed") &&
      (ledgerStatus === "accepted" || ledgerStatus === "unknown")
    ) {
      continue;
    }

    await prisma.transportLedger.update({
      where: { id: row.id },
      data: {
        status: ledgerStatus,
        deliveredAt: ledgerStatus === "delivered" ? deliveredAt : undefined,
        failureReason:
          ledgerStatus === "failed"
            ? failureReason
            : ledgerStatus === "delivered"
              ? null
              : undefined,
      },
    });
    updated += 1;
  }

  if (message && messageStatus) {
    if (
      !(
        (message.status === "delivered" || message.status === "failed") &&
        (messageStatus === "queued" || messageStatus === "sent")
      ) &&
      // The row is written as "sent" once Blooio accepts it; a late
      // message.queued must not walk it back.
      !(message.status === "sent" && messageStatus === "queued")
    ) {
      await prisma.message.update({
        where: { id: message.id },
        data: {
          status: messageStatus,
          errorReason: messageStatus === "failed" ? failureReason : null,
        },
      });
      updated += 1;
    }
  }

  let corrected = false;
  // Blooio reports device_send_error on nearly every SMS/RCS send about three
  // minutes in, and some of those texts do arrive (the status later flips to
  // delivered). Record the failure, but do not tell the owner a text failed
  // on that signal alone.
  const unreliableFailure = isUnreliableBlooioFailure(failureReason);
  if (input.event === "message.failed" && unreliableFailure) {
    logger.info("blooio_status.correction_held", { externalId, failureReason });
  }
  if (input.event === "message.failed" && !unreliableFailure) {
    const tenantId =
      ledgers[0]?.tenantId ?? message?.conversation.tenantId ?? null;
    if (tenantId) {
      const result = await correctFailedSend({
        tenantId,
        externalId,
        failureReason,
        originalBody: message?.body ?? null,
        sourceConversationId: message?.conversationId ?? null,
        sourceMode: message?.conversation.mode ?? null,
      });
      corrected = result.posted;
    } else {
      logger.warn("blooio_status.failed_no_tenant", { externalId });
    }
  }

  logger.info("blooio_status.reconciled", {
    externalId,
    event: input.event,
    ledgerRows: ledgers.length,
    updated,
    corrected,
  });

  return { updated, corrected };
}
