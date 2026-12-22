// Per-channel document-send retry. Uses existing conversation_event
// idempotency rows. No new table. A successful or unknown channel is
// replayed without another send.

import {
  findIdempotentDispatch,
  recordIdempotentDispatch,
  type DispatchRecord,
} from "@/lib/delivery/dispatch-idempotency";
import type { ChannelDeliveryResult } from "@/lib/inbox/document-delivery-result";
import type { DocumentSendChannel } from "@/lib/inbox/document-send-request";

export function documentSendLegacyKey(
  kind: "quote" | "invoice",
  documentId: string,
): string {
  return `${kind}-send:${documentId}`;
}

export function documentSendChannelKey(
  kind: "quote" | "invoice",
  documentId: string,
  channel: DocumentSendChannel,
): string {
  return `${kind}-send:${documentId}:${channel}`;
}

export type DocumentChannelLedger = {
  sms: DispatchRecord | null;
  email: DispatchRecord | null;
  legacy: DispatchRecord | null;
};

export async function lookupDocumentChannelLedger(
  tenantId: string,
  kind: "quote" | "invoice",
  documentId: string,
): Promise<DocumentChannelLedger> {
  const [sms, email, legacy] = await Promise.all([
    findIdempotentDispatch(tenantId, documentSendChannelKey(kind, documentId, "sms")),
    findIdempotentDispatch(tenantId, documentSendChannelKey(kind, documentId, "email")),
    findIdempotentDispatch(tenantId, documentSendLegacyKey(kind, documentId)),
  ]);
  return { sms, email, legacy };
}

export type ChannelSendDecision =
  | { action: "send" }
  | { action: "replay"; result: ChannelDeliveryResult };

/**
 * Decide whether a requested channel may be sent.
 * Channel-scoped success is replayed. A legacy document-level row proves only
 * its recorded channel; the other channel is unknown and must not resend.
 */
export function planDocumentChannelSends(
  requested: { sms: boolean; email: boolean },
  ledger: DocumentChannelLedger,
): { sms: ChannelSendDecision; email: ChannelSendDecision } {
  return {
    sms: requested.sms
      ? planOneChannel("sms", ledger)
      : { action: "replay", result: { status: "skipped", reason: "channel not selected" } },
    email: requested.email
      ? planOneChannel("email", ledger)
      : { action: "replay", result: { status: "skipped", reason: "channel not selected" } },
  };
}

function planOneChannel(
  channel: DocumentSendChannel,
  ledger: DocumentChannelLedger,
): ChannelSendDecision {
  if (ledger[channel]) {
    return { action: "replay", result: { status: "sent" } };
  }
  if (ledger.legacy) {
    if (ledger.legacy.channel === channel) {
      return { action: "replay", result: { status: "sent" } };
    }
    return {
      action: "replay",
      result: { status: "unknown", reason: "prior send channel is not proven" },
    };
  }
  return { action: "send" };
}

export function documentChannelPlanNeedsSend(plan: {
  sms: ChannelSendDecision;
  email: ChannelSendDecision;
}): boolean {
  return plan.sms.action === "send" || plan.email.action === "send";
}

export function replayedChannelResult(
  decision: ChannelSendDecision,
): ChannelDeliveryResult {
  return decision.action === "replay"
    ? decision.result
    : { status: "unknown", reason: "prior send channel is not proven" };
}

export async function recordDocumentChannelSend(opts: {
  tenantId: string;
  conversationId: string | null;
  customerActorId: string | null;
  kind: "quote" | "invoice";
  documentId: string;
  channel: DocumentSendChannel;
  messageId: string;
}): Promise<void> {
  if (!opts.conversationId) return;
  await recordIdempotentDispatch({
    tenantId: opts.tenantId,
    conversationId: opts.conversationId,
    customerActorId: opts.customerActorId,
    idempotencyKey: documentSendChannelKey(opts.kind, opts.documentId, opts.channel),
    channel: opts.channel,
    messageId: opts.messageId,
  });
}
