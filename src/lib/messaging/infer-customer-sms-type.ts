// Map village dashboard POSTs onto catalog ids. Village cannot be edited in
// this stage, so inference has to work from eventKind and idempotency keys.

import {
  isCustomerCommunicationCatalogId,
  type CustomerCommunicationCatalogId,
} from "@/lib/provider/customer-communication-policy";
import {
  isCustomerStatusEvent,
  type CustomerStatusEvent,
} from "@/lib/delivery/customer-status-sms";
import { logger } from "@/lib/logger";

const STATUS_EVENTS = new Set<CustomerStatusEvent>([
  "on_the_way",
  "arrived",
  "running_late",
  "completed",
]);

export function inferCustomerSmsMessageType(opts: {
  tenantId: string;
  messageType?: string | null;
  eventKind?: string | null;
  bookingId?: string | null;
  idempotencyKey: string;
}): CustomerCommunicationCatalogId {
  if (opts.messageType && isCustomerCommunicationCatalogId(opts.messageType)) {
    return opts.messageType;
  }

  const key = opts.idempotencyKey;
  if (key.startsWith("invoice-reminder:")) return "invoiceReminderManual";
  if (key.startsWith("review-request")) return "reviewRequests";
  if (key.startsWith("reminder:")) return "appointmentReminders30m";
  if (key.includes("agreement")) return "agreementNotices";

  const eventKind = opts.eventKind;
  if (eventKind && isCustomerStatusEvent(eventKind)) {
    if (eventKind === "starts_soon") return "appointmentReminders30m";
    if (eventKind === "confirm_24h") return "appointmentConfirmations24h";
    if (eventKind === "review_request") return "reviewRequests";
    if (eventKind === "receipt") return "receiptDelivery";
    if (eventKind === "document") return "quoteDelivery";
    if (STATUS_EVENTS.has(eventKind)) return "statusUpdates";
    if (eventKind === "status") {
      return opts.bookingId ? "statusUpdates" : "customerWelcome";
    }
  }

  logger.info("customer_sms.message_type_inferred", {
    tenantId: opts.tenantId,
    idempotencyKey: key,
    eventKind: eventKind ?? null,
    messageType: "customerWelcome",
  });
  return "customerWelcome";
}

export function bookingNoticeMessageType(
  kind: "booking_requested" | "booking_confirmed" | "booking_declined" | "booking_updated",
): CustomerCommunicationCatalogId {
  if (kind === "booking_requested") return "requestAcknowledgments";
  if (kind === "booking_updated") return "scheduleChanges";
  return "bookingResponses";
}
