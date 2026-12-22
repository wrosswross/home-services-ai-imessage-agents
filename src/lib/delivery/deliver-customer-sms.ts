// Deliver a single outbound SMS to a customer for a tenant, recorded in comms
// (comms.messages + transport_ledger) with proper conversation linkage.
//
// This is the shared delivery path for dashboard-initiated texts that are NOT
// document cards: invoice payment reminders, manual review requests, and
// ServiceAgreement notices (via /api/inbox/agreement-notify or the
// agreement-visit-reminder Inngest fn). The village dashboard composes the
// message copy (it owns the provider name + public links) and calls the inbox
// SMS endpoints; comms handles identity resolution, group-first topology
//, suppression, and the message/ledger writes via dispatchToCustomer.

import type { DispatchToCustomerResult } from "@/lib/delivery/dispatch-to-customer";
import type { CustomerStatusEvent } from "@/lib/delivery/customer-status-sms";
import { gatewayDeps } from "@/lib/gateway/deps";
import { kindForSetting } from "@/lib/gateway/kinds";
import { sendToCustomer } from "@/lib/gateway/send-to-customer";
import { tryNormalizePhone } from "@/lib/identity/normalize";
import type { CustomerCommunicationCatalogId } from "@/lib/provider/customer-communication-policy";

export type DeliverCustomerSmsResult =
  | DispatchToCustomerResult
  | {
      ok: true;
      channel: "sms";
      messageId: string;
      queued: true;
      sendAt?: string;
      /** The gateway holds it and delivers it itself; the caller's queue item is done. */
      handedOff: true;
    }
  | { ok: false; reason: "invalid_phone" };

/** Sends a person started (a dashboard tap or typed text), not automated ones. */
const OWNER_INITIATED_TYPES = new Set<CustomerCommunicationCatalogId>([
  "invoiceReminderManual",
  "customerWelcome",
]);

/**
 * Text a customer through the Customer Message Gateway,
 * which applies settings, dedupe, quiet hours, the daily cap
 * and the content guard, then hands the text to dispatchToCustomer (group-first
 * topology, suppression, message + ledger rows). A duplicate of a text that
 * already went reports the original as sent, so retries stay idempotent.
 */
export async function deliverCustomerSms(opts: {
  tenantId: string;
  phoneE164: string;
  body: string;
  idempotencyKey: string;
  /** Selects group-opener wording when a new customer_group is created. */
  eventKind?: CustomerStatusEvent;
  messageType?: CustomerCommunicationCatalogId;
  customerId?: string | null;
  bookingId?: string | null;
  existingQueueItemId?: string | null;
  reviewRequestId?: string | null;
  /** Skip group-first and send on this 1:1 thread (firstReplyMode=direct). */
  directConversationId?: string | null;
  /** The appointment slot a booking notice is about (wall-clock ISO). */
  slot?: string | null;
  /**
   * Vinny wrote this text (a first reply to a lead, a quote nudge). Untagged
   * sends count as the owner's on the customer's lead.
   */
  leadActor?: "owner" | "vinny";
}): Promise<DeliverCustomerSmsResult> {
  const normalized = tryNormalizePhone(opts.phoneE164);
  if (!normalized) return { ok: false, reason: "invalid_phone" };

  const result = await sendToCustomer(
    {
      tenantId: opts.tenantId,
      kind: kindForSetting(opts.messageType ?? null, opts.eventKind ?? null),
      channel: "sms",
      to: normalized,
      body: opts.body,
      customerId: opts.customerId ?? null,
      bookingId: opts.bookingId ?? null,
      slot: opts.slot ?? null,
      // No named setting means the caller sends ungated, as it always has.
      ...(opts.messageType ? { messageType: opts.messageType } : { skipSettings: true }),
      // A status tap, a manual reminder, a typed text: not automated, so no
      // quiet-hours wait or daily cap.
      automated:
        Boolean(opts.messageType) &&
        !OWNER_INITIATED_TYPES.has(opts.messageType!) &&
        !opts.eventKind,
      sms: {
        idempotencyKey: opts.idempotencyKey,
        ...(opts.eventKind ? { eventKind: opts.eventKind } : {}),
        ...(opts.directConversationId ? { directConversationId: opts.directConversationId } : {}),
        ...(opts.existingQueueItemId ? { existingQueueItemId: opts.existingQueueItemId } : {}),
        ...(opts.reviewRequestId ? { reviewRequestId: opts.reviewRequestId } : {}),
        ...(opts.leadActor ? { leadActor: opts.leadActor } : {}),
      },
    },
    gatewayDeps,
  );

  if (result.status === "sent") {
    return { ok: true, channel: "sms", messageId: result.messageId ?? result.sendId ?? "" };
  }
  if (result.status === "deferred") {
    // "queued_by_policy": the channel put it back on the caller's queue, which
    // still owns it. Anything else, the gateway delivers it itself.
    if (result.reason === "queued_by_policy") {
      return {
        ok: true,
        channel: "sms",
        messageId: result.messageId ?? result.sendId ?? "",
        queued: true,
        ...(result.sendAt ? { sendAt: result.sendAt } : {}),
      };
    }
    return {
      ok: true,
      channel: "sms",
      messageId: result.messageId ?? result.sendId ?? "",
      queued: true,
      handedOff: true,
      ...(result.sendAt ? { sendAt: result.sendAt } : {}),
    };
  }
  if (result.reason === "duplicate" && result.messageId) {
    return { ok: true, channel: "sms", messageId: result.messageId };
  }
  return { ok: false, reason: result.reason };
}
