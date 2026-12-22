// Map real DocumentDelivery outcomes onto the typed InboxActionReceipt
// contract. Legacy top-level channel/delivery stay populated for old clients.

import type {
  ChannelDeliveryResult,
  DocumentDelivery,
} from "@/lib/inbox/document-delivery-result";
import { buildActionReceipt } from "@/lib/inbox/task-lifecycle";
import type {
  InboxActionReceipt,
  InboxChannel,
  InboxReceiptDelivery,
  InboxReceiptDeliveryReasonCode,
  InboxReceiptDeliveryStatus,
} from "@/lib/inbox/types";

const REASON_CODES = new Set<InboxReceiptDeliveryReasonCode>([
  "no_email",
  "no_email_endpoint",
  "no_phone",
  "missing_phone",
  "suppressed",
  "sms_suppressed",
  "opted_out",
  "proactive_disabled",
  "outbound_email_disabled",
  "empty_message",
  "no_channel",
  "channel_already_sent",
  "channel_unknown",
]);

const REASON_ALIASES: Record<string, InboxReceiptDeliveryReasonCode> = {
  "no phone on file": "no_phone",
  "phone number on file is not valid": "no_phone",
  "no village text number is set up": "no_channel",
  "customer replied stop to texts": "sms_suppressed",
  "no email on file": "no_email",
  "channel not selected": "no_channel",
  "proactive customer messages paused": "proactive_disabled",
  "payment receipts disabled": "proactive_disabled",
  "prior send channel is not proven": "channel_unknown",
  "already sent": "channel_already_sent",
};

export function parseReceiptReasonCode(
  value: unknown,
): InboxReceiptDeliveryReasonCode | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  if (REASON_CODES.has(trimmed as InboxReceiptDeliveryReasonCode)) {
    return trimmed as InboxReceiptDeliveryReasonCode;
  }
  return REASON_ALIASES[trimmed.toLowerCase()];
}

function receiptStatus(
  result: ChannelDeliveryResult,
): InboxReceiptDeliveryStatus {
  return result.status;
}

function reasonCodeFromResult(
  result: ChannelDeliveryResult,
): InboxReceiptDeliveryReasonCode | undefined {
  if (!("reason" in result) || !result.reason) return undefined;
  return parseReceiptReasonCode(result.reason);
}

export function deliveriesFromDocumentDelivery(
  delivery: DocumentDelivery,
): InboxReceiptDelivery[] {
  const rows: InboxReceiptDelivery[] = [];
  for (const channel of ["sms", "email"] as const) {
    const result = delivery[channel];
    const reasonCode = reasonCodeFromResult(result);
    rows.push(
      reasonCode
        ? { channel, status: receiptStatus(result), reasonCode }
        : { channel, status: receiptStatus(result) },
    );
  }
  return rows;
}

const ACCEPTED: ReadonlySet<ChannelDeliveryResult["status"]> = new Set([
  "queued",
  "sent",
  "delivered",
]);

/** Legacy single-channel projection: first accepted channel, else first failed, else SMS. */
export function legacyChannelFromDocumentDelivery(
  delivery: DocumentDelivery,
): InboxChannel {
  if (ACCEPTED.has(delivery.sms.status)) return "sms";
  if (ACCEPTED.has(delivery.email.status)) return "email";
  if (delivery.sms.status === "failed") return "sms";
  if (delivery.email.status === "failed") return "email";
  return "sms";
}

export function legacyDeliveryFromChannelResult(
  result: ChannelDeliveryResult,
): InboxActionReceipt["delivery"] {
  if (result.status === "skipped") {
    return {
      status: "unknown",
      errorReason: reasonCodeFromResult(result) ?? null,
    };
  }
  return {
    status: result.status,
    errorReason:
      result.status === "failed"
        ? (reasonCodeFromResult(result) ?? null)
        : null,
  };
}

export function buildReceiptFromDocumentDelivery(input: {
  recipient: string;
  amountCents?: number | null;
  timestamp?: Date;
  entityKind: "quote" | "invoice";
  entityId: string;
  delivery: DocumentDelivery;
}): InboxActionReceipt {
  const channel = legacyChannelFromDocumentDelivery(input.delivery);
  return buildActionReceipt({
    recipient: input.recipient,
    channel,
    amountCents: input.amountCents ?? null,
    timestamp: input.timestamp,
    providerActionState: "done",
    externalOutcomeState: "pending",
    entityKind: input.entityKind,
    entityId: input.entityId,
    delivery: legacyDeliveryFromChannelResult(input.delivery[channel]),
    deliveries: deliveriesFromDocumentDelivery(input.delivery),
  });
}
