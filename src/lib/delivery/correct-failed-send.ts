// When a carrier later fails a send Village already reported, post an honest
// correction into provider_dm. Never post into a customer group (model doc §4.6).

import type { InboxTaskKind } from "@prisma/client";

import { notifyProvider } from "@/lib/delivery/notify-provider";
import {
  documentTaskKindsForTool,
  parseDocumentSendIdentity,
} from "@/lib/inbox/document-send-identity";
import { reopenInboxTask } from "@/lib/inbox/task-lifecycle";
import { logger } from "@/lib/logger";
import { prisma } from "@/lib/prisma";

const CORRECTION_MARKER = "deliveryCorrectionFor";

function kindsFromNonDocumentToolCalls(raw: unknown): InboxTaskKind[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const names = raw.flatMap((entry) => {
    if (!entry || typeof entry !== "object") return [];
    const name = (entry as { name?: unknown }).name;
    return typeof name === "string" && name ? [name] : [];
  });
  if (names.includes("relay_to_customer")) {
    return ["confirm_send", "callback_requested"];
  }
  if (names.includes("send_calendar_invite") || names.includes("reschedule_calendar_invite")) {
    return ["schedule_conflict", "callback_requested"];
  }
  return undefined;
}

export async function correctFailedSend(opts: {
  tenantId: string;
  externalId: string;
  failureReason: string | null;
  /** Snippet of the original outbound body for context. */
  originalBody: string | null;
  /** Conversation that held the failed outbound (may be a group). */
  sourceConversationId: string | null;
  sourceMode: string | null;
}): Promise<{ posted: boolean; reason?: string }> {
  if (!opts.externalId) {
    return { posted: false, reason: "no_external_id" };
  }

  // Idempotency: one correction per Blooio message id.
  const existing = await prisma.conversationEvent.findFirst({
    where: {
      tenantId: opts.tenantId,
      kind: "status_change",
      metadata: {
        path: [CORRECTION_MARKER],
        equals: opts.externalId,
      },
    },
    select: { id: true },
  });
  if (existing) {
    return { posted: false, reason: "already_corrected" };
  }

  // Do not correct a correction (or other provider_dm system notes about delivery).
  const bodyLower = (opts.originalBody ?? "").toLowerCase();
  if (
    bodyLower.includes("could not be delivered") ||
    bodyLower.includes("text failed") ||
    bodyLower.includes("delivery failed")
  ) {
    return { posted: false, reason: "skip_correction_loop" };
  }

  const reason = (opts.failureReason ?? "the carrier rejected it").trim();
  const snippet = (opts.originalBody ?? "").trim().replace(/\s+/g, " ").slice(0, 80);
  const about =
    snippet.length > 0 ? `The text starting "${snippet}${snippet.length >= 80 ? "…" : ""}"` : "A recent Village text";

  const message =
    `${about} could not be delivered (${reason}). ` +
    `Village accepted it from our side, but the carrier failed it. ` +
    `Try email, or message them directly from your phone.`;

  const notify = await notifyProvider({
    tenantId: opts.tenantId,
    message,
    sourceConversationId: opts.sourceConversationId ?? undefined,
    pendingFacts: {
      [CORRECTION_MARKER]: opts.externalId,
      deliveryFailureReason: reason,
      sourceMode: opts.sourceMode,
    },
  });

  if (!notify.ok) {
    logger.warn("delivery_correction.notify_failed", {
      tenantId: opts.tenantId,
      externalId: opts.externalId,
      reason: notify.reason,
    });
    return { posted: false, reason: notify.reason };
  }

  // Record against the source conversation when we have one; else provider thread
  // is fine for idempotency lookups by metadata path.
  const conversationId =
    opts.sourceConversationId ??
    (
      await prisma.conversation.findFirst({
        where: { tenantId: opts.tenantId, mode: "provider_dm", active: true },
        select: { id: true },
      })
    )?.id;

  if (opts.sourceConversationId) {
    const failedMessage = await prisma.message.findFirst({
      where: {
        blooioMessageSid: opts.externalId,
        conversation: { tenantId: opts.tenantId },
      },
      select: { toolCalls: true },
    });
    const identity = parseDocumentSendIdentity(failedMessage?.toolCalls);
    const fallbackKinds =
      !identity || (!identity.taskId && !identity.entityId && identity.toolName)
        ? identity?.toolName
          ? documentTaskKindsForTool(identity.toolName)
          : kindsFromNonDocumentToolCalls(failedMessage?.toolCalls)
        : undefined;
    await reopenInboxTask({
      tenantId: opts.tenantId,
      referencedConversationId: opts.sourceConversationId,
      reason: "delivery_failure",
      ...(identity?.taskId ? { taskId: identity.taskId } : {}),
      ...(identity?.entityId
        ? { entityKind: identity.entityKind, entityId: identity.entityId }
        : {}),
      ...(fallbackKinds && !identity?.taskId && !identity?.entityId
        ? { kind: fallbackKinds }
        : {}),
    });
  }

  if (conversationId) {
    await prisma.conversationEvent.create({
      data: {
        tenantId: opts.tenantId,
        conversationId,
        kind: "status_change",
        summary: "Outbound SMS delivery failed; provider notified",
        metadata: {
          [CORRECTION_MARKER]: opts.externalId,
          failureReason: reason,
          sourceMode: opts.sourceMode,
        },
      },
    });
  }

  logger.info("delivery_correction.posted", {
    tenantId: opts.tenantId,
    externalId: opts.externalId,
    sourceMode: opts.sourceMode,
  });

  return { posted: true };
}
