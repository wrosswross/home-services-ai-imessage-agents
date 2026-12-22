// What a customer message is about, and how the gateway treats each kind
//.

import type { GatewaySendKind } from "@prisma/client";

import type { CustomerCommunicationCatalogId } from "@/lib/provider/customer-communication-policy";

export type GatewayKind = GatewaySendKind;

/** The owner's setting that governs each kind. */
export const KIND_SETTING: Record<GatewayKind, CustomerCommunicationCatalogId | null> = {
  agent_reply: "conversationalReplies",
  booking_confirmation: "bookingResponses",
  calendar_invite: "calendarInvites",
  invite_update: "calendarInvites",
  confirmation_24h: "appointmentConfirmations24h",
  reminder_30m: "appointmentReminders30m",
  on_my_way: "statusUpdates",
  status_update: "statusUpdates",
  invoice: "invoiceDelivery",
  quote: "quoteDelivery",
  receipt: "receiptDelivery",
  payment_reminder: "paymentReminders",
  review_request: "reviewRequests",
  intro: "customerWelcome",
  // The caller names the setting for a one-off notice.
  notice: null,
};

/**
 * Sent because time passed or a record changed, not because a person asked
 * for it right now. Only these wait out quiet hours and count toward the
 * daily cap. On-my-way is the owner acting in real time.
 */
export const AUTOMATED_KINDS: ReadonlySet<GatewayKind> = new Set<GatewayKind>([
  "booking_confirmation",
  "calendar_invite",
  "invite_update",
  "confirmation_24h",
  "reminder_30m",
  "status_update",
  "invoice",
  "quote",
  "receipt",
  "payment_reminder",
  "review_request",
  "intro",
  "notice",
]);

/** Due at a time set by the appointment itself; quiet hours would make them late. */
export const QUIET_EXEMPT_KINDS: ReadonlySet<GatewayKind> = new Set<GatewayKind>([
  "reminder_30m",
  "on_my_way",
]);

/** A change to a booking waits a few minutes so the next change replaces it. */
export const DEBOUNCED_KINDS: ReadonlySet<GatewayKind> = new Set<GatewayKind>([
  "invite_update",
]);

/** Free text, where the same kind can carry different messages (C3 adds a body hash). */
export const FREE_TEXT_KINDS: ReadonlySet<GatewayKind> = new Set<GatewayKind>([
  "agent_reply",
  "notice",
  "intro",
  "status_update",
]);

/** Inbound dashboard sends name a setting; map it back to a kind. */
export function kindForSetting(
  messageType: CustomerCommunicationCatalogId | null | undefined,
  eventKind?: string | null,
): GatewayKind {
  if (eventKind === "on_the_way") return "on_my_way";
  switch (messageType) {
    case "appointmentReminders30m":
      return "reminder_30m";
    case "appointmentConfirmations24h":
      return "confirmation_24h";
    case "statusUpdates":
      return "status_update";
    case "reviewRequests":
      return "review_request";
    case "paymentReminders":
    case "invoiceReminderManual":
      return "payment_reminder";
    case "receiptDelivery":
      return "receipt";
    case "invoiceDelivery":
      return "invoice";
    case "quoteDelivery":
      return "quote";
    case "bookingResponses":
      return "booking_confirmation";
    case "calendarInvites":
      return "calendar_invite";
    case "scheduleChanges":
      return "invite_update";
    case "customerWelcome":
      return "intro";
    case "conversationalReplies":
      return "agent_reply";
    default:
      return "notice";
  }
}
