// The only place the gateway hands a customer message to a channel. SMS goes
// through dispatchToCustomer (suppression, group-first, message + ledger rows);
// email through sendOutboundEmail.

import type { CustomerCommunicationCatalogId } from "@/lib/provider/customer-communication-policy";
import type { CustomerStatusEvent } from "@/lib/delivery/customer-status-sms";

export type GatewayEmailPayload = {
  trigger?: string;
  attachments?: Array<{ filename: string; contentBase64: string; contentType: string }>;
  ccProviderEmail?: boolean;
  replyCode?: string;
  toName?: string;
};

export type GatewaySmsPayload = {
  /** The caller's own key, so its retry cache keeps working. */
  idempotencyKey?: string;
  eventKind?: CustomerStatusEvent;
  directConversationId?: string | null;
  existingQueueItemId?: string | null;
  reviewRequestId?: string | null;
  /** Whose words these are, for the customer's lead. */
  leadActor?: "owner" | "vinny";
};

/**
 * The message is a quote or invoice itself. At send time the
 * document sender delivers it (text with the PDF, and email) and marks it
 * sent; before that, during the owner's hold, it is still a draft.
 */
export type GatewayDocumentPayload = {
  type: "invoice" | "quote";
  id: string;
};

export type TransportInput = {
  sendId: string;
  /** The gateway kind; picks the email trigger when none is given. */
  kind?: string;
  tenantId: string;
  conversationId: string | null;
  customerActorId: string | null;
  customerId: string | null;
  bookingId: string | null;
  recipient: string;
  body: string;
  subject: string | null;
  /** The setting to re-check at the channel; null for an owner-requested send. */
  messageType: CustomerCommunicationCatalogId | null;
  /**
   * The owner asked for this send. The email channel rebuilds
   * a setting from its trigger, so it needs to be told explicitly.
   */
  ownerRequested?: boolean;
  sms?: GatewaySmsPayload;
  email?: GatewayEmailPayload;
  document?: GatewayDocumentPayload;
};

export type TransportResult =
  | { status: "sent"; messageId: string | null; externalId: string | null; threadId?: string | null }
  | { status: "deferred"; messageId: string | null; sendAt: Date | null; reason: string }
  | { status: "suppressed" | "failed"; reason: string };

export async function sendSmsTransport(input: TransportInput): Promise<TransportResult> {
  const [{ dispatchToCustomer }, { prisma }] = await Promise.all([
    import("@/lib/delivery/dispatch-to-customer"),
    import("@/lib/prisma"),
  ]);
  const actorId =
    input.customerActorId ??
    (
      await prisma.actor.upsert({
        where: { phoneE164: input.recipient },
        update: {},
        create: { kind: "homeowner", phoneE164: input.recipient, intakeVersion: 1 },
        select: { id: true },
      })
    ).id;

  const result = await dispatchToCustomer({
    tenantId: input.tenantId,
    customerActorId: actorId,
    body: input.body,
    channelPreference: "sms",
    // One key per gateway row: a retried delivery replays instead of resending.
    idempotencyKey: input.sms?.idempotencyKey ?? `gateway:${input.sendId}`,
    ...(input.messageType ? { messageType: input.messageType } : {}),
    customerId: input.customerId,
    bookingId: input.bookingId,
    customerPhone: input.recipient,
    ...(input.sms?.eventKind ? { eventKind: input.sms.eventKind } : {}),
    ...(input.sms?.directConversationId ? { directConversationId: input.sms.directConversationId } : {}),
    ...(input.sms?.existingQueueItemId ? { existingQueueItemId: input.sms.existingQueueItemId } : {}),
    ...(input.sms?.reviewRequestId ? { reviewRequestId: input.sms.reviewRequestId } : {}),
    ...(input.sms?.leadActor ? { leadActor: input.sms.leadActor } : {}),
  });
  if (!result.ok) {
    return { status: result.reason === "customer_unreachable" ? "failed" : "suppressed", reason: result.reason };
  }
  if (result.queued) {
    return {
      status: "deferred",
      messageId: result.messageId,
      sendAt: result.sendAt ? new Date(result.sendAt) : null,
      reason: "queued_by_policy",
    };
  }
  return { status: "sent", messageId: result.messageId, externalId: null };
}

/**
 * The email trigger for each kind when the caller didn't name one (a Village
 * send through /api/gateway/send). The trigger picks the template and the
 * fallback setting at the channel, so a wrong default mislabels the email.
 */
export const KIND_EMAIL_TRIGGER: Record<string, string> = {
  calendar_invite: "calendar_invite",
  invite_update: "schedule_change",
  booking_confirmation: "schedule_change",
  invoice: "invoice_delivery",
  quote: "quote_delivery",
  receipt: "receipt_delivery",
  payment_reminder: "payment_reminder",
  review_request: "review_request",
};

export async function sendEmailTransport(input: TransportInput): Promise<TransportResult> {
  const { sendOutboundEmail } = await import("@/lib/channels/agentmail/outbound");
  const email = input.email ?? {};
  const result = await sendOutboundEmail({
    tenantId: input.tenantId,
    toEmail: input.recipient,
    ...(email.toName ? { toName: email.toName } : {}),
    subject: input.subject ?? "",
    bodyText: input.body,
    ...(email.attachments?.length
      ? {
          attachments: email.attachments.map((a) => ({
            filename: a.filename,
            content: Buffer.from(a.contentBase64, "base64"),
            contentType: a.contentType,
          })),
        }
      : {}),
    ...(input.conversationId ? { conversationId: input.conversationId } : {}),
    trigger: (email.trigger ?? (input.kind ? KIND_EMAIL_TRIGGER[input.kind] : undefined) ?? "schedule_change") as Parameters<
      typeof sendOutboundEmail
    >[0]["trigger"],
    ...(input.messageType ? { messageType: input.messageType } : {}),
    ...(input.ownerRequested ? { ownerRequested: true } : {}),
    customerId: input.customerId,
    bookingId: input.bookingId,
    ccProviderEmail: email.ccProviderEmail ?? true,
    ...(email.replyCode ? { replyCode: email.replyCode } : {}),
    idempotencyKey: `gateway:${input.sendId}`,
  });
  if (result.status === "sent") {
    return { status: "sent", messageId: null, externalId: result.messageId || null, threadId: result.threadId || null };
  }
  if (result.status === "queued") {
    return { status: "deferred", messageId: null, sendAt: null, reason: result.reason ?? "queued_by_policy" };
  }
  return {
    status: result.status === "failed" ? "failed" : "suppressed",
    reason: result.reason ?? result.status,
  };
}

/**
 * Deliver a held quote or invoice once its hold is up. Owner-requested,
 * so the owner's delivery toggles don't stop it. The owner hears about a
 * send that didn't reach anyone.
 */
export async function sendDocumentTransport(
  input: TransportInput & { channel?: "sms" | "email" },
): Promise<TransportResult> {
  const doc = input.document!;
  const [{ sendInvoiceDocument, sendQuoteDocument }, { deliveredSomewhere, describeDelivery }, limit] =
    await Promise.all([
      import("@/lib/inbox/send-document"),
      import("@/lib/inbox/document-delivery-result"),
      import("@/lib/inbox/document-plan-limit"),
    ]);
  const tellOwner = async (message: string) => {
    const { notifyProvider } = await import("@/lib/delivery/notify-provider");
    await notifyProvider({
      tenantId: input.tenantId,
      ...(input.conversationId ? { sourceConversationId: input.conversationId } : {}),
      message,
    }).catch(() => undefined);
  };
  try {
    const result =
      doc.type === "invoice"
        ? await sendInvoiceDocument(input.tenantId, doc.id, input.conversationId, { ownerRequested: true })
        : await sendQuoteDocument(input.tenantId, doc.id, input.conversationId, { ownerRequested: true });
    if (!deliveredSomewhere(result.delivery)) {
      const why = describeDelivery(result.delivery, result.customerName);
      await tellOwner(
        `The ${doc.type} for ${result.customerName ?? "your customer"} didn't go out: ${why}. Here's the link to send yourself: ${result.publicUrl}`,
      );
      return { status: "failed", reason: "not_delivered" };
    }
    // The owner was told it would go by text (or email). If that channel
    // didn't carry it but another did, say so: a silent partial failure is
    // how an owner once believed a text went out that never did.
    const promised = input.channel === "email" ? result.delivery.email : result.delivery.sms;
    const promisedOk = ["sent", "delivered", "queued"].includes(promised.status);
    if (!promisedOk && !result.alreadySent) {
      await tellOwner(
        `Heads up: the ${doc.type} for ${result.customerName ?? "your customer"} went out, but ${describeDelivery(result.delivery, result.customerName ?? "them")}.`,
      );
    }
    if (doc.type === "quote" && !result.alreadySent) {
      // Same event Village fires for a send from the app, tagged as by text.
      const { trackProviderEvent } = await import("@/lib/posthog/track-provider");
      void trackProviderEvent(input.tenantId, "quote_sent", {
        quote_id: doc.id,
        total_cents: result.totalCents,
        source: "text",
      });
    }
    return { status: "sent", messageId: null, externalId: null };
  } catch (err) {
    const { AutopayChargePendingError, DocumentNotSendableError } = await import(
      "@/lib/sending/not-sendable"
    );
    if (err instanceof AutopayChargePendingError) {
      await tellOwner(
        "The invoice didn't go out: that visit is being charged to the card on file, and the customer gets a receipt once it goes through.",
      );
      return { status: "suppressed", reason: "autopay_pending" };
    }
    if (err instanceof DocumentNotSendableError) {
      await tellOwner(`The ${doc.type} didn't go out: it was ${err.status === "withdrawn" ? "withdrawn" : "voided"} before it sent.`);
      return { status: "suppressed", reason: "document_withdrawn" };
    }
    if (err instanceof limit.DocumentLimitReachedError) {
      await tellOwner(`The ${doc.type} didn't go out: you've hit this month's limit on your plan.`);
      return { status: "suppressed", reason: "plan_limit" };
    }
    throw err;
  }
}
