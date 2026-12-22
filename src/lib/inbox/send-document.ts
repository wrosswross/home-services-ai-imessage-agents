// Unified "send a drafted quote/invoice" path for the Inbox.
//
// Called by the BFF send endpoints (/api/inbox/quotes|invoices/[id]/send).
// Responsibilities:
//   1. Flip the public.* row draft -> sent (markQuoteSent / markInvoiceSent).
//   2. Render the PDF and deliver to the customer (email if known; Blooio card
//      to the customer's phone otherwise / additionally).
//   3. Write a comms.conversation_events row (quote_sent / invoice_sent) so the
//      inline card renders in the provider's Inbox thread.
//
// Delivery is best-effort: a delivery failure does NOT roll back the status
// flip or the conversation event - the document is still recorded as sent and
// the provider can re-share. This mirrors create-quote/create-invoice behavior.
//
// Best-effort must not mean silent. Every send returns a per-channel
// `DocumentDelivery` so the caller (and the agent) can say which channel
// actually carried the document. Previously the transport result was discarded
// and the tool always reported success, so the agent told a provider his
// invoice had been texted when no text ever went out.

import { Prisma } from "@prisma/client";

import { logger } from "@/lib/logger";
import { prisma } from "@/lib/prisma";
import { inngest } from "@/lib/inngest";
import { blooioAdapter } from "@/lib/channels/blooio/adapter";
import { sendOutboundEmail } from "@/lib/channels/agentmail/outbound";
import {
  resolveCustomerCoordinationSmsTarget,
  type CustomerSmsChatTarget,
} from "@/lib/delivery/customer-provider-group";
import {
  documentChannelPlanNeedsSend,
  lookupDocumentChannelLedger,
  planDocumentChannelSends,
  recordDocumentChannelSend,
  replayedChannelResult,
} from "@/lib/inbox/document-channel-idempotency";
import { deliveriesFromDocumentDelivery } from "@/lib/inbox/document-delivery-receipt";
import { persistDocumentSendTaskReceipt } from "@/lib/inbox/persist-document-send-receipt";
import {
  selectedDocumentChannels,
  type DocumentSendChannel,
} from "@/lib/inbox/document-send-request";
import {
  buildDocumentSendPlan,
  DOCUMENT_SEND_SKIP,
  resolveCustomerEmail,
} from "@/lib/documents/document-send-plan";
import type { InboxActionReceipt, InboxReceiptDelivery } from "@/lib/inbox/types";
import {
  defaultDocumentSmsCaption,
  documentSmsContainsPublicUrl,
  resolveEditedDocumentSmsBody,
} from "@/lib/inbox/document-sms-body";
import { blooioSendWithLinkPreview } from "@/lib/delivery/sms-link-preview";
import {
  buildDocumentEmailSubject,
  buildDocumentPdfFilename,
  buildDocumentPdfUrl,
  buildDocumentPublicUrl,
} from "@/lib/documents/document-delivery";
import {
  invoiceEmailOpening,
  invoiceServiceLabel,
  receiptEmailOpening,
} from "@/lib/documents/document-email-opening";
import {
  renderQuotePdfByToken,
  renderInvoicePdfByToken,
} from "@/lib/documents/render-pdf";
import { assertDocumentWithinPlan } from "@/lib/inbox/document-plan-limit";
import * as publicWrite from "@/lib/provider/public-write";
import { writeBackCustomerEmail } from "@/lib/provider/write-back-customer-email";
import {
  deliveredSomewhere,
  type ChannelDeliveryResult,
  type DocumentDelivery,
} from "@/lib/inbox/document-delivery-result";
import { buildThreadCardMetadata } from "@/lib/inbox/thread-cards";
import { resolveDocumentConversationIdByPhone } from "@/lib/inbox/resolve-threads";
import { fileUndeliveredChargeReceipt } from "@/lib/inbox/undelivered-charge-receipt";
import {
  claimReceiptDelivery,
  completeReceiptDelivery,
} from "@/lib/inbox/receipt-delivery-idempotency";
import {
  buildDocumentSendToolCalls,
  lookupDocumentInboxTask,
  stampDocumentTaskEntity,
  type DocumentSendIdentity,
} from "@/lib/inbox/document-send-identity";
import { tryNormalizePhone } from "@/lib/identity/normalize";
import {
  enqueueDeferredSms,
  loadAndResolveSend,
  resolvedChannelsInclude,
} from "@/lib/messaging/gate-customer-send";

export type SendDocumentResult = {
  token: string;
  publicUrl: string;
  totalCents: number;
  status: string;
  customerName: string;
  delivery: DocumentDelivery;
  /** Independent per-channel view of `delivery`. Always derived, never invented. */
  deliveries: InboxReceiptDelivery[];
  /**
   * Present only when a Needs You task transition actually persisted this
   * receipt. Standalone sends omit it.
   */
  receipt?: InboxActionReceipt;
  /** True when a prior send already delivered this document (no re-text/email). */
  alreadySent?: boolean;
};

export type SendDocumentOptions = {
  /** Provider-edited SMS. Never log this string. */
  smsBody?: string;
  /**
   * The owner asked for this send. Their delivery toggles,
   * per-customer overrides and quiet hours don't stop it; opt-outs do.
   */
  ownerRequested?: boolean;
  /** When omitted, both SMS and email are attempted (legacy default). */
  channels?: DocumentSendChannel[];
};

export type SendInvoiceDocumentOptions = SendDocumentOptions & {
  /** Stable identity supplied by Village's canonical paid transition event. */
  receiptTransitionId?: string;
  /** Receipts for an automatic card charge carry Village's turn-off link. */
  autopayOffUrl?: string;
  /** Last 4 of the card an automatic charge used (with autopayOffUrl). */
  autopayCardLast4?: string;
  /**
   * What the automatic charge took from the card (the PaymentIntent amount),
   * with autopayOffUrl. The autopay receipt says exactly this, never a cash
   * tip recorded on the side. Falls back to the invoice total, which is what
   * Village charges.
   */
  autopayChargedCents?: number;
};

const AUTOPAY_OFF_LEAD = "To turn off automatic payments:";

/** Counsel's terms promise the turn-off link in every payment text. */
export function withAutopayOffLink(caption: string, autopayOffUrl: string | undefined): string {
  return autopayOffUrl ? `${caption} ${AUTOPAY_OFF_LEAD} ${autopayOffUrl}` : caption;
}

/**
 * A text held for quiet hours goes out later without the PDF or the link
 * message, so it carries the link itself. The invoice text ends in a colon
 * that the link completes. An autopay receipt's page link goes before the
 * turn-off line, so the last link in the text is never mistaken for the
 * receipt (or the receipt for the turn-off).
 */
export function deferredDocumentSmsBody(
  caption: string,
  publicPageUrl: string | null | undefined,
): string {
  const url = publicPageUrl?.trim();
  if (!url || caption.includes(url)) return caption;
  const offAt = caption.indexOf(` ${AUTOPAY_OFF_LEAD} `);
  if (offAt !== -1) {
    return `${caption.slice(0, offAt)}\n${url}\n${caption.slice(offAt + 1)}`;
  }
  return caption.endsWith(":") ? `${caption} ${url}` : `${caption}\n${url}`;
}

/** The receipt email's line for an automatic card charge. */
export function autopayOffEmailLine(autopayOffUrl: string): string {
  return `${AUTOPAY_OFF_LEAD} ${autopayOffUrl}`;
}

function formatCurrency(cents: number): string {
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
  }).format(cents / 100);
}

/**
 * "$150.00 charged to your card": an automatic charge's receipt says exactly
 * what the card was charged, never a cash tip recorded on the side.
 */
export function autopayReceiptAmountLine(chargedCents: number): string {
  return `${formatCurrency(chargedCents)} charged to your card`;
}

/** "$150.00 total", or "$150.00 plus a $20.00 tip" when the customer tipped. */
export function receiptAmountLine(totalCents: number, tipCents: number | null | undefined): string {
  return tipCents && tipCents > 0
    ? `${formatCurrency(totalCents)} plus a ${formatCurrency(tipCents)} tip`
    : `${formatCurrency(totalCents)} total`;
}

function attachDirectFallbackConversation(
  target: CustomerSmsChatTarget | null,
  fallbackConversationId: string | null,
): CustomerSmsChatTarget | null {
  if (
    !target ||
    target.isGroup ||
    target.conversationId ||
    !fallbackConversationId
  ) {
    return target;
  }
  return { ...target, conversationId: fallbackConversationId };
}

function withDeliveries(
  result: Omit<SendDocumentResult, "deliveries">,
): SendDocumentResult {
  return {
    ...result,
    deliveries: deliveriesFromDocumentDelivery(result.delivery),
  };
}

async function recordSuccessfulDocumentChannels(opts: {
  tenantId: string;
  conversationId: string | null;
  kind: "quote" | "invoice";
  documentId: string;
  delivery: DocumentDelivery;
}): Promise<void> {
  if (!opts.conversationId) return;
  const customerActorId = await resolveCustomerActorId(
    opts.conversationId,
    opts.tenantId,
  );
  const channels: DocumentSendChannel[] = [];
  if (
    opts.delivery.sms.status === "sent" ||
    opts.delivery.sms.status === "delivered"
  ) {
    channels.push("sms");
  }
  if (
    opts.delivery.email.status === "sent" ||
    opts.delivery.email.status === "queued" ||
    opts.delivery.email.status === "delivered"
  ) {
    channels.push("email");
  }
  for (const channel of channels) {
    try {
      await recordDocumentChannelSend({
        tenantId: opts.tenantId,
        conversationId: opts.conversationId,
        customerActorId,
        kind: opts.kind,
        documentId: opts.documentId,
        channel,
        messageId: `${opts.kind}:${opts.documentId}:${channel}`,
      });
    } catch (err) {
      logger.warn("inbox.send_document.idempotency_record_failed", {
        tenantId: opts.tenantId,
        channel,
        err: String(err),
      });
    }
  }
}

async function maybePersistSendReceipt(opts: {
  tenantId: string;
  taskId: string | undefined;
  kind: "quote" | "invoice";
  entityId: string;
  customerName: string;
  totalCents: number;
  delivery: DocumentDelivery;
}): Promise<InboxActionReceipt | undefined> {
  if (!opts.taskId) return undefined;
  const receipt = await persistDocumentSendTaskReceipt({
    tenantId: opts.tenantId,
    taskId: opts.taskId,
    kind: opts.kind,
    entityId: opts.entityId,
    customerName: opts.customerName,
    totalCents: opts.totalCents,
    delivery: opts.delivery,
  });
  return receipt ?? undefined;
}

/**
 * Audit an outbound document SMS the same way dispatch-to-customer does.
 * Without this there is no record that a document was ever texted, which is
 * what made "did the customer get the invoice?" unanswerable.
 */
async function recordDocumentSms(opts: {
  tenantId: string;
  conversationId: string | null;
  body: string;
  messageSid: string;
  ok: boolean;
  error: string | null;
  identity?: DocumentSendIdentity | null;
}): Promise<void> {
  try {
    let messageId: string | null = null;
    if (opts.conversationId) {
      const message = await prisma.message.create({
        data: {
          conversationId: opts.conversationId,
          channel: "sms",
          direction: "outbound",
          authorActorId: null,
          status: opts.ok ? "sent" : "failed",
          body: opts.body,
          blooioMessageSid: opts.messageSid || null,
          errorReason: opts.error,
          toolCalls: opts.identity
            ? buildDocumentSendToolCalls(opts.identity)
            : [],
        },
        select: { id: true },
      });
      messageId = message.id;
    }

    // Ledger the attempt even with no conversation to hang it off, so a 1:1
    // fallback send is still auditable.
    await prisma.transportLedger.create({
      data: {
        tenantId: opts.tenantId,
        messageId,
        channel: "sms",
        direction: "outbound",
        provider: "blooio",
        costMicros: BigInt(0),
        externalId: opts.messageSid || null,
      },
    });
  } catch (err) {
    logger.warn("inbox.send_document.audit_failed", {
      tenantId: opts.tenantId,
      err: String(err),
    });
  }
}

async function resolveCustomerActorId(
  conversationId: string | null,
  tenantId: string,
): Promise<string | null> {
  if (!conversationId) return null;
  const conv = await prisma.conversation.findFirst({
    where: { id: conversationId, tenantId },
    select: {
      participants: {
        where: { removedAt: null, role: "homeowner" },
        select: { actorId: true },
        take: 1,
      },
    },
  });
  return conv?.participants[0]?.actorId ?? null;
}

function skippedSmsReason(
  phone: string | null,
  target: CustomerSmsChatTarget | null,
): string {
  return (
    buildDocumentSendPlan({
      customerPhone: phone,
      customerEmail: null,
      smsTarget: target,
    }).sms.skipReason ?? DOCUMENT_SEND_SKIP.noPhone
  );
}

/**
 * Text a document PDF as a real MMS/iMessage attachment (+ optional public URL
 * for OG) to the customer. Prefers a Village + provider + customer group when
 * the provider phone is known.
 *
 * Uses Blooio `attachments[]` (not card `parts[]`) so the PDF actually arrives
 * as a file rather than a link-preview that often lands as text-only on SMS.
 *
 * Reports `sent` only when Blooio accepted the primary (attachment) send,
 * `skipped` when we never attempted it (no/invalid phone, opt-out, no sender
 * number), and `failed` with the transport error otherwise. Callers must
 * surface this rather than assume success.
 */
export async function deliverPdfToCustomerPhone(
  tenantId: string,
  toPhoneE164: string | null,
  pdfUrl: string,
  trailingText: string,
  opts?: {
    publicPageUrl?: string | null;
    isReceipt?: boolean;
    identity?: DocumentSendIdentity | null;
    target?: CustomerSmsChatTarget | null;
    messageType?: "quoteDelivery" | "invoiceDelivery" | "receiptDelivery";
    bookingId?: string | null;
    ownerRequested?: boolean;
    /** An automatic card charge's receipt: see ResolveSendInput.paymentRequired. */
    paymentRequired?: boolean;
  },
): Promise<
  ChannelDeliveryResult & {
    conversationId?: string | null;
    smsThread?: "group" | "direct";
  }
> {
  if (!toPhoneE164) return { status: "skipped", reason: skippedSmsReason(null, null) };

  // Known-contacts policy: the phone-on-file condition is already satisfied here
  // (the document carries the customer's number). Opt-outs are enforced inside
  // blooioAdapter: do not re-check isSmsSuppressed here.
  const normalized = tryNormalizePhone(toPhoneE164);
  if (!normalized) {
    logger.warn("inbox.send_document.bad_phone", { tenantId });
    return { status: "skipped", reason: skippedSmsReason(toPhoneE164, null) };
  }

  const target =
    opts?.target === undefined
      ? await resolveCustomerCoordinationSmsTarget({
          tenantId,
          customerPhoneE164: normalized,
          isReceipt: opts?.isReceipt === true,
        })
      : opts.target;
  if (!target) {
    logger.warn("inbox.send_document.no_sms_route", { tenantId });
    return { status: "skipped", reason: skippedSmsReason(normalized, null) };
  }

  const messageType = opts?.messageType ?? (opts?.isReceipt ? "receiptDelivery" : "invoiceDelivery");
  const decision = await loadAndResolveSend({
    tenantId,
    messageType,
    bookingId: opts?.bookingId,
    customer: { phone: normalized },
    ...(opts?.ownerRequested ? { ownerRequested: true } : {}),
    ...(opts?.paymentRequired ? { paymentRequired: true } : {}),
  });
  if (decision.outcome === "block" || !resolvedChannelsInclude(decision, "text")) {
    return {
      status: "skipped",
      reason: decision.reason,
    };
  }
  if (decision.outcome === "defer") {
    logger.warn("resolve_send.deferred_without_attachment", {
      tenantId,
      messageType,
      reason: decision.reason,
      attachmentCount: 1,
    });
    await enqueueDeferredSms({
      tenantId,
      messageType,
      body: deferredDocumentSmsBody(trailingText, opts?.publicPageUrl),
      phoneE164: normalized,
      sendAt: decision.sendAt,
      bookingId: opts?.bookingId,
      conversationId: target.conversationId,
    });
    return {
      status: "queued",
      reason: decision.reason,
      conversationId: target.conversationId,
      smsThread: target.isGroup ? "group" : "direct",
    };
  }

  const result = await blooioAdapter.sendAttachments({
    fromPhoneE164: target.fromPhoneE164,
    toPhoneE164: target.chatId,
    attachmentUrls: [pdfUrl],
    text: trailingText,
  });

  if (
    result.status === "failed" &&
    typeof result.error === "string" &&
    result.error.startsWith("sms_suppressed")
  ) {
    logger.info("inbox.send_document.sms_suppressed", { tenantId });
    return { status: "skipped", reason: "customer replied STOP to texts" };
  }

  await recordDocumentSms({
    tenantId,
    conversationId: target.conversationId,
    body: trailingText,
    messageSid: result.messageSid,
    ok: result.status === "accepted",
    error: result.error ?? null,
    identity: opts?.identity ?? null,
  });

  const smsThread: "group" | "direct" = target.isGroup ? "group" : "direct";

  if (result.status !== "accepted") {
    logger.warn("inbox.send_document.sms_rejected", {
      tenantId,
      error: result.error,
    });
    return {
      status: "failed",
      reason: result.error ?? "carrier rejected the message",
      conversationId: target.conversationId,
      smsThread,
    };
  }

  // Follow with URL-only so iOS can unfurl the public page OG card.
  const publicPageUrl = opts?.publicPageUrl?.trim();
  if (publicPageUrl) {
    await blooioSendWithLinkPreview({
      fromPhoneE164: target.fromPhoneE164,
      toPhoneE164: target.chatId,
      caption: "",
      url: publicPageUrl,
    }).catch((err) =>
      logger.warn("inbox.send_document.og_url_failed", {
        tenantId,
        err: String(err),
      }),
    );
  }

  return { status: "sent", conversationId: target.conversationId, smsThread };
}

export async function sendQuoteDocument(
  tenantId: string,
  quoteId: string,
  conversationId: string | null,
  options: SendDocumentOptions = {},
): Promise<SendDocumentResult> {
  // Counts a draft against the owner's month (Free: 10 quotes). Throws
  // DocumentLimitReachedError before anything is marked sent or delivered.
  await assertDocumentWithinPlan(tenantId, "quote", quoteId);
  const quote = await publicWrite.markQuoteSent(tenantId, quoteId);
  const formatted = formatCurrency(quote.totalCents);
  const publicPageUrl = buildDocumentPublicUrl("quote", quote.token);
  const includes = quote.lineItems.map((li) => li.name);
  const businessName = quote.providerBusinessName ?? "Your provider";
  const emailSubject = buildDocumentEmailSubject({
    kind: "quote",
    businessName,
    customerName: quote.customerName,
    totalCents: quote.totalCents,
  });
  const pdfFilename = buildDocumentPdfFilename({
    businessName,
    customerName: quote.customerName,
  });
  const pdfUrl = buildDocumentPdfUrl("quote", quote.token, pdfFilename);
  const selected = selectedDocumentChannels(options.channels);
  const smsCaption = options.smsBody
    ? resolveEditedDocumentSmsBody({
        kind: "quote",
        publicUrl: publicPageUrl,
        editedBody: options.smsBody,
      })
    : defaultDocumentSmsCaption({
        kind: "quote",
        customerName: quote.customerName,
        formattedTotal: formatted,
        // Same service wording as invoices; a quote has no plan title.
        service: invoiceServiceLabel({ lineItems: quote.lineItems }),
        businessName: quote.providerBusinessName ?? undefined,
      });

  // Dashboard sends arrive without a conversation id. Prefer an active
  // customer_group so every document artifact stays in the shared room.
  const effectiveConversationId =
    conversationId ??
    (await resolveDocumentConversationIdByPhone(tenantId, quote.customerPhone));

  const channelPlan = planDocumentChannelSends(
    selected,
    await lookupDocumentChannelLedger(tenantId, "quote", quote.id),
  );
  if (!documentChannelPlanNeedsSend(channelPlan)) {
    logger.info("inbox.send_quote.already_sent", {
      tenantId,
      quoteId: quote.id,
    });
    const delivery: DocumentDelivery = {
      sms: replayedChannelResult(channelPlan.sms),
      email: replayedChannelResult(channelPlan.email),
      smsThread: null,
    };
    return withDeliveries({
      token: quote.token,
      publicUrl: publicPageUrl,
      totalCents: quote.totalCents,
      status: quote.status,
      customerName: quote.customerName,
      delivery,
      alreadySent: true,
    });
  }

  const resolvedSmsTarget =
    channelPlan.sms.action === "send" && quote.customerPhone
      ? await resolveCustomerCoordinationSmsTarget({
          tenantId,
          customerPhoneE164: quote.customerPhone,
        })
      : null;
  const smsTarget = attachDirectFallbackConversation(
    resolvedSmsTarget,
    effectiveConversationId,
  );
  const deliveryConversationId =
    smsTarget?.conversationId ?? effectiveConversationId;

  // ── Best-effort customer delivery ──
  const customerEmail = await resolveCustomerEmail(
    tenantId,
    quote.customerName,
    quote.customerEmail,
  );
  let emailThreadId: string | null = null;
  let emailResult: ChannelDeliveryResult = {
    status: "skipped",
    reason:
      buildDocumentSendPlan({
        customerPhone: quote.customerPhone,
        customerEmail,
        smsTarget: smsTarget,
      }).email.skipReason ?? DOCUMENT_SEND_SKIP.noEmail,
  };
  if (channelPlan.email.action === "replay") {
    emailResult = channelPlan.email.result;
  } else if (customerEmail) {
    try {
      if (!quote.customerEmail) {
        await publicWrite
          .patchQuoteCustomerEmail(tenantId, quote.id, customerEmail)
          .catch((err) =>
            logger.warn("inbox.send_quote.patch_email_failed", {
              err: String(err),
            }),
          );
      }
      const rendered = await renderQuotePdfByToken(quote.token);
      if (!rendered) {
        throw new Error(`Quote PDF not found for token ${quote.token}`);
      }
      const result = await sendOutboundEmail({
        tenantId,
        toEmail: customerEmail,
        toName: quote.customerName,
        subject: emailSubject,
        bodyText: [
          // No customer name: we often only have the full name.
          "Hi,",
          "",
          `Please find your quote${quote.providerBusinessName?.trim() ? ` from ${quote.providerBusinessName.trim()}` : ""} attached (${formatted} total).`,
          `View online: ${publicPageUrl}`,
          ...(quote.notes ? ["", `Notes: ${quote.notes}`] : []),
        ].join("\n"),
        attachments: [
          {
            filename: pdfFilename,
            content: rendered.buffer,
            contentType: "application/pdf",
          },
        ],
        trigger: "quote_delivery",
        ...(options.ownerRequested ? { ownerRequested: true } : {}),
        messageType: "quoteDelivery",
        ccProviderEmail: true,
        conversationId: deliveryConversationId ?? undefined,
      });
      emailThreadId = result.threadId ?? null;
      if (result.status === "sent") {
        emailResult = { status: "sent" };
      } else if (result.status === "queued") {
        emailResult = {
          status: "queued",
          reason: result.reason ?? "quiet hours or warmup",
        };
      } else {
        emailResult = { status: "failed", reason: result.status };
      }
      if (emailResult.status === "sent" || emailResult.status === "queued") {
        const customerActorId = await resolveCustomerActorId(
          deliveryConversationId,
          tenantId,
        );
        await writeBackCustomerEmail({
          tenantId,
          email: customerEmail,
          customerName: quote.customerName,
          customerPhone: quote.customerPhone,
          actorId: customerActorId,
        });
      }
    } catch (err) {
      logger.warn("inbox.send_quote.email_failed", {
        err: String(err),
        tenantId,
      });
      emailResult = { status: "failed", reason: "email provider error" };
    }
  }

  const quoteTask = await lookupDocumentInboxTask({
    tenantId,
    conversationId: deliveryConversationId,
    entityKind: "quote",
    entityId: quote.id,
  });
  if (quoteTask) {
    await stampDocumentTaskEntity({
      tenantId,
      taskId: quoteTask.id,
      entityKind: "quote",
      entityId: quote.id,
    });
  }
  const quoteIdentity: DocumentSendIdentity = {
    toolName: "send_quote",
    entityKind: "quote",
    entityId: quote.id,
    ...(quoteTask ? { taskId: quoteTask.id } : {}),
  };

  let smsResult: ChannelDeliveryResult & {
    conversationId?: string | null;
    smsThread?: "group" | "direct";
  };
  if (channelPlan.sms.action === "replay") {
    smsResult = channelPlan.sms.result;
  } else {
    try {
      smsResult = await deliverPdfToCustomerPhone(
        tenantId,
        quote.customerPhone,
        pdfUrl,
        smsCaption,
        {
          publicPageUrl: documentSmsContainsPublicUrl(smsCaption, publicPageUrl)
            ? null
            : publicPageUrl,
          identity: quoteIdentity,
          target: smsTarget,
          messageType: "quoteDelivery",
          ...(options.ownerRequested ? { ownerRequested: true } : {}),
        },
      );
    } catch (err) {
      logger.warn("inbox.send_quote.sms_failed", { err: String(err), tenantId });
      smsResult = { status: "failed", reason: "text could not be sent" };
    }
  }

  const delivery: DocumentDelivery = {
    sms: smsResult,
    email: emailResult,
    smsThread: smsResult.smsThread ?? null,
  };
  if (!deliveredSomewhere(delivery)) {
    logger.error("inbox.send_quote.undelivered", {
      tenantId,
      quoteId: quote.id,
      sms: smsResult,
      email: emailResult,
    });
  }

  const idempotencyConversationId =
    smsResult.conversationId ?? deliveryConversationId;
  if (deliveredSomewhere(delivery) && idempotencyConversationId) {
    await recordSuccessfulDocumentChannels({
      tenantId,
      conversationId: idempotencyConversationId,
      kind: "quote",
      documentId: quote.id,
      delivery,
    });
  }

  // ── Inline card event ──
  if (idempotencyConversationId) {
    try {
      const customerActorId = await resolveCustomerActorId(
        idempotencyConversationId,
        tenantId,
      );
      await prisma.conversationEvent.create({
        data: {
          tenantId,
          conversationId: idempotencyConversationId,
          customerActorId,
          kind: "quote_sent",
          summary: `Quote for ${quote.customerName} - ${formatted}`,
          metadata: buildThreadCardMetadata({
            token: quote.token,
            title: quote.customerName,
            customerName: quote.customerName,
            address: quote.customerAddress,
            note: quote.notes,
            includes,
            totalCents: quote.totalCents,
            publicUrl: publicPageUrl,
            pdfUrl,
            entityKind: "quote",
            entityId: quote.id,
          }) as Prisma.InputJsonValue,
        },
      });
    } catch (err) {
      logger.warn("inbox.send_quote.event_failed", {
        err: String(err),
        tenantId,
      });
    }
  }

  await inngest
    .send({
      name: "comms/quote.created",
      data: {
        quoteId: quote.id,
        tenantId,
        customerEmail,
        threadId: emailThreadId,
      },
    })
    .catch((err) =>
      logger.warn("inbox.send_quote.emit_failed", { err: String(err) }),
    );

  const receipt = await maybePersistSendReceipt({
    tenantId,
    taskId: quoteTask?.id,
    kind: "quote",
    entityId: quote.id,
    customerName: quote.customerName,
    totalCents: quote.totalCents,
    delivery,
  });

  return withDeliveries({
    token: quote.token,
    publicUrl: publicPageUrl,
    totalCents: quote.totalCents,
    status: quote.status,
    customerName: quote.customerName,
    delivery,
    ...(receipt ? { receipt } : {}),
  });
}

export async function sendInvoiceDocument(
  tenantId: string,
  invoiceId: string,
  conversationId: string | null,
  options: SendInvoiceDocumentOptions = {},
): Promise<SendDocumentResult> {
  // A paid receipt is money already collected and never spends a credit.
  // A first send counts against the owner's month (Free: 5 invoices).
  if (!options.receiptTransitionId) {
    await assertDocumentWithinPlan(tenantId, "invoice", invoiceId);
  }
  const invoice = await publicWrite.markInvoiceSent(tenantId, invoiceId);
  const formatted = formatCurrency(invoice.totalCents);
  // Paid before it ever went out: the provider collected in person, so this is a
  // receipt. Every customer-facing string drops the ask, and we skip the payment
  // reminder chain entirely rather than scheduling sleeps that would no-op.
  const isReceipt = invoice.status === "paid";
  if (options.receiptTransitionId && !isReceipt) {
    throw new Error("Cannot deliver a receipt for an unpaid invoice");
  }
  const receiptTransitionId =
    options.receiptTransitionId ?? (isReceipt ? "paid-v1" : null);
  const publicPageUrl = buildDocumentPublicUrl("invoice", invoice.token);
  const includes = invoice.lineItems.map((li) => li.name);
  const serviceLabel = invoiceServiceLabel({
    planTitle: invoice.planTitle,
    lineItems: invoice.lineItems,
  });
  const businessName = invoice.providerBusinessName ?? "Your provider";
  const isAutopayReceipt = isReceipt && Boolean(options.autopayOffUrl);
  // A receipt thanks for what was paid, tip included. An automatic charge's
  // receipt says what the card was charged and nothing else: a
  // cash tip logged on the side was never on the card.
  const receiptPaidCents = isAutopayReceipt
    ? (options.autopayChargedCents ?? invoice.totalCents)
    : invoice.totalCents + (invoice.tipCents ?? 0);
  const emailSubject = buildDocumentEmailSubject({
    kind: "invoice",
    businessName,
    customerName: invoice.customerName,
    totalCents: isAutopayReceipt ? receiptPaidCents : invoice.totalCents,
    isPaid: isReceipt,
    tipCents: isAutopayReceipt ? 0 : invoice.tipCents,
  });
  const pdfFilename = buildDocumentPdfFilename({
    businessName,
    customerName: invoice.customerName,
  });
  const pdfUrl = buildDocumentPdfUrl("invoice", invoice.token, pdfFilename);
  // Paid-receipt worker keeps the existing claim path. Provider-form body
  // and channel selection apply only to the canonical unpaid send.
  const selected = isReceipt
    ? { sms: true, email: true }
    : selectedDocumentChannels(options.channels);
  const smsCaption = !isReceipt && options.smsBody
    ? resolveEditedDocumentSmsBody({
        kind: "invoice",
        publicUrl: publicPageUrl,
        editedBody: options.smsBody,
      })
    : withAutopayOffLink(
        defaultDocumentSmsCaption({
          kind: "invoice",
          customerName: invoice.customerName,
          formattedTotal: isReceipt ? formatCurrency(receiptPaidCents) : formatted,
          invoiceNumber: invoice.invoiceNumber,
          isReceipt,
          service: serviceLabel,
          businessName: invoice.providerBusinessName ?? undefined,
          // An automatic charge's receipt is the visit's one text:
          // it says which card was charged.
          ...(isAutopayReceipt
            ? { chargedCardLast4: options.autopayCardLast4 ?? null, businessName }
            : {}),
        }),
        isReceipt ? options.autopayOffUrl : undefined,
      );

  // See sendQuoteDocument: thread dashboard sends (no conversationId) into the
  // customer's existing conversation when one exists.
  const effectiveConversationId =
    conversationId ??
    (await resolveDocumentConversationIdByPhone(
      tenantId,
      invoice.customerPhone,
    ));

  const channelPlan = isReceipt
    ? null
    : planDocumentChannelSends(
        selected,
        await lookupDocumentChannelLedger(tenantId, "invoice", invoice.id),
      );

  let receiptDeliveryId: string | null = null;
  if (isReceipt) {
    if (!receiptTransitionId) {
      throw new Error(
        "Paid invoice is missing its payment transition identity",
      );
    }
    const claim = await claimReceiptDelivery({
      tenantId,
      invoiceId: invoice.id,
      paymentTransitionId: receiptTransitionId,
    });
    if (!claim.claimed) {
      logger.info("inbox.send_receipt.already_processed", {
        tenantId,
        invoiceId: invoice.id,
        paymentTransitionId: receiptTransitionId,
        completed: claim.completed,
      });
      return withDeliveries({
        token: invoice.token,
        publicUrl: publicPageUrl,
        totalCents: invoice.totalCents,
        status: invoice.status,
        customerName: invoice.customerName,
        delivery: claim.delivery,
        alreadySent: true,
      });
    }
    receiptDeliveryId = claim.id;
  } else if (channelPlan && !documentChannelPlanNeedsSend(channelPlan)) {
    logger.info("inbox.send_invoice.already_sent", {
      tenantId,
      invoiceId: invoice.id,
    });
    return withDeliveries({
      token: invoice.token,
      publicUrl: publicPageUrl,
      totalCents: invoice.totalCents,
      status: invoice.status,
      customerName: invoice.customerName,
      delivery: {
        sms: replayedChannelResult(channelPlan.sms),
        email: replayedChannelResult(channelPlan.email),
        smsThread: null,
      },
      alreadySent: true,
    });
  }

  // An automatic card charge's receipt is the one message counsel's terms
  // promise each time the card is charged: the owner's receipt setting
  // doesn't stop it (opt-outs and quiet hours still apply).
  const paymentRequired = isAutopayReceipt;
  const receiptDecision = isReceipt
    ? await loadAndResolveSend({
        tenantId,
        messageType: "receiptDelivery",
        ...(options.ownerRequested ? { ownerRequested: true } : {}),
        ...(paymentRequired ? { paymentRequired: true } : {}),
        customer: {
          phone: invoice.customerPhone,
          email: invoice.customerEmail,
        },
      })
    : null;
  const receiptDeliveryEnabled =
    !isReceipt ||
    (receiptDecision !== null &&
      receiptDecision.outcome !== "block" &&
      (resolvedChannelsInclude(receiptDecision, "text") ||
        resolvedChannelsInclude(receiptDecision, "email") ||
        receiptDecision.outcome === "defer"));
  const receiptSkipReason =
    receiptDecision?.outcome === "block"
      ? receiptDecision.detail
      : "payment receipts disabled";
  const resolvedSmsTarget =
    receiptDeliveryEnabled &&
    invoice.customerPhone &&
    (isReceipt || channelPlan?.sms.action === "send")
      ? await resolveCustomerCoordinationSmsTarget({
          tenantId,
          customerPhoneE164: invoice.customerPhone,
          isReceipt,
        })
      : null;
  const smsTarget = attachDirectFallbackConversation(
    resolvedSmsTarget,
    effectiveConversationId,
  );
  const deliveryConversationId =
    smsTarget?.conversationId ?? effectiveConversationId;

  const customerEmail = await resolveCustomerEmail(
    tenantId,
    invoice.customerName,
    invoice.customerEmail,
  );
  let emailThreadId: string | null = null;
  let emailResult: ChannelDeliveryResult = {
    status: "skipped",
    reason:
      isReceipt && !receiptDeliveryEnabled
        ? receiptSkipReason
        : (buildDocumentSendPlan({
            customerPhone: invoice.customerPhone,
            customerEmail,
            smsTarget,
          }).email.skipReason ?? DOCUMENT_SEND_SKIP.noEmail),
  };
  if (channelPlan?.email.action === "replay") {
    emailResult = channelPlan.email.result;
  } else if (customerEmail && receiptDeliveryEnabled) {
    try {
      if (!invoice.customerEmail && !isReceipt) {
        await publicWrite
          .patchInvoiceCustomerEmail(tenantId, invoice.id, customerEmail)
          .catch((err) =>
            logger.warn("inbox.send_invoice.patch_email_failed", {
              err: String(err),
            }),
          );
      }
      const rendered = await renderInvoicePdfByToken(invoice.token);
      if (!rendered) {
        throw new Error(`Invoice PDF not found for token ${invoice.token}`);
      }
      const result = await sendOutboundEmail({
        tenantId,
        toEmail: customerEmail,
        toName: invoice.customerName,
        subject: emailSubject,
        bodyText: [
          // Opens with a thank-you. It replaces the "Hi {name},"
          // greeting so the thank-you is the first line.
          isReceipt
            ? receiptEmailOpening({
                formattedAmount: formatCurrency(receiptPaidCents),
                service: serviceLabel,
              })
            : invoiceEmailOpening({
                businessName: invoice.providerBusinessName,
                service: serviceLabel,
              }),
          "",
          ...(isReceipt
            ? [
                `Your receipt ${invoice.invoiceNumber} is attached (${
                  isAutopayReceipt
                    ? autopayReceiptAmountLine(receiptPaidCents)
                    : receiptAmountLine(invoice.totalCents, invoice.tipCents)
                }).`,
                "This is paid in full, so there is nothing due. It is just for your records.",
              ]
            : [
                `Please find invoice ${invoice.invoiceNumber} attached (${formatted} total).`,
              ]),
          `View online: ${publicPageUrl}`,
          ...(invoice.notes ? ["", `Notes: ${invoice.notes}`] : []),
          // Counsel's terms promise the turn-off link in every payment message.
          ...(isReceipt && options.autopayOffUrl
            ? ["", autopayOffEmailLine(options.autopayOffUrl)]
            : []),
          // No closing thank-you: the receipt already opens with one,
          // and the email signature carries the business name.
        ].join("\n"),
        attachments: [
          {
            filename: pdfFilename,
            content: rendered.buffer,
            contentType: "application/pdf",
          },
        ],
        trigger: isReceipt ? "receipt_delivery" : "invoice_delivery",
        ...(options.ownerRequested ? { ownerRequested: true } : {}),
        ...(paymentRequired ? { paymentRequired: true } : {}),
        messageType: isReceipt ? "receiptDelivery" : "invoiceDelivery",
        ccProviderEmail: true,
        conversationId: deliveryConversationId ?? undefined,
      });
      emailThreadId = result.threadId ?? null;
      if (result.status === "sent") {
        emailResult = { status: "sent" };
      } else if (result.status === "queued") {
        emailResult = {
          status: "queued",
          reason: result.reason ?? "quiet hours or warmup",
        };
      } else {
        emailResult = { status: "failed", reason: result.status };
      }
      if (
        !isReceipt &&
        (emailResult.status === "sent" || emailResult.status === "queued")
      ) {
        const customerActorId = await resolveCustomerActorId(
          deliveryConversationId,
          tenantId,
        );
        await writeBackCustomerEmail({
          tenantId,
          email: customerEmail,
          customerName: invoice.customerName,
          customerPhone: invoice.customerPhone,
          actorId: customerActorId,
        });
      }
    } catch (err) {
      logger.warn("inbox.send_invoice.email_failed", {
        err: String(err),
        tenantId,
      });
      emailResult = { status: "failed", reason: "email provider error" };
    }
  }

  const invoiceTask = await lookupDocumentInboxTask({
    tenantId,
    conversationId: deliveryConversationId,
    entityKind: "invoice",
    entityId: invoice.id,
  });
  if (invoiceTask) {
    await stampDocumentTaskEntity({
      tenantId,
      taskId: invoiceTask.id,
      entityKind: "invoice",
      entityId: invoice.id,
    });
  }
  const invoiceIdentity: DocumentSendIdentity = {
    toolName: "send_invoice",
    entityKind: "invoice",
    entityId: invoice.id,
    ...(invoiceTask ? { taskId: invoiceTask.id } : {}),
  };

  let smsResult: ChannelDeliveryResult & {
    conversationId?: string | null;
    smsThread?: "group" | "direct";
  };
  if (channelPlan?.sms.action === "replay") {
    smsResult = channelPlan.sms.result;
  } else if (!receiptDeliveryEnabled) {
    smsResult = { status: "skipped", reason: receiptSkipReason };
  } else {
    try {
      smsResult = await deliverPdfToCustomerPhone(
        tenantId,
        invoice.customerPhone,
        pdfUrl,
        smsCaption,
        {
          publicPageUrl: documentSmsContainsPublicUrl(smsCaption, publicPageUrl)
            ? null
            : publicPageUrl,
          isReceipt,
          identity: invoiceIdentity,
          target: smsTarget,
          messageType: isReceipt ? "receiptDelivery" : "invoiceDelivery",
          ...(options.ownerRequested ? { ownerRequested: true } : {}),
          ...(paymentRequired ? { paymentRequired: true } : {}),
        },
      );
    } catch (err) {
      logger.warn("inbox.send_invoice.sms_failed", {
        err: String(err),
        tenantId,
      });
      smsResult = { status: "failed", reason: "text could not be sent" };
    }
  }

  const delivery: DocumentDelivery = {
    sms: smsResult,
    email: emailResult,
    smsThread: smsResult.smsThread ?? null,
  };

  // Persist both channel outcomes before any optional thread-card bookkeeping.
  // A webhook retry sees this durable claim and cannot send either channel twice.
  if (receiptDeliveryId) {
    await completeReceiptDelivery(receiptDeliveryId, delivery);
  }

  // The status flip already happened in markInvoiceSent, so these columns are
  // the only place a reader can tell "sent" from "actually reached someone".
  if (deliveredSomewhere(delivery)) {
    // Receipt transitions are owned by Village. Their delivery outcome lives
    // in comms.receipt_deliveries, so the receipt worker must not write public.*.
    if (!isReceipt) {
      await publicWrite.clearInvoiceSendFailure(tenantId, invoice.id);
    }
    const idempotencyConversationId =
      smsResult.conversationId ?? deliveryConversationId;
    if (idempotencyConversationId && !receiptDeliveryId) {
      await recordSuccessfulDocumentChannels({
        tenantId,
        conversationId: idempotencyConversationId,
        kind: "invoice",
        documentId: invoice.id,
        delivery,
      });
    }
  } else {
    const reason =
      smsResult.status === "sent" || smsResult.status === "delivered"
        ? ""
        : ("reason" in smsResult ? smsResult.reason : undefined) ?? "unknown";
    logger.error("inbox.send_invoice.undelivered", {
      tenantId,
      invoiceId: invoice.id,
      sms: smsResult,
      email: emailResult,
    });
    // An automatic charge's receipt that reached nobody: the owner hears.
    if (paymentRequired) {
      await fileUndeliveredChargeReceipt({
        tenantId,
        invoiceId: invoice.id,
        invoiceNumber: invoice.invoiceNumber,
        customerName: invoice.customerName,
        // "The card was charged ...": what the card was charged, like the receipt.
        formattedTotal: formatCurrency(receiptPaidCents),
        conversationId: effectiveConversationId ?? null,
        smsReason: reason || smsResult.status,
        emailReason: ("reason" in emailResult ? emailResult.reason : undefined) ?? emailResult.status,
      });
    }
    if (!isReceipt) {
      await publicWrite.recordInvoiceSendFailure(
        tenantId,
        invoice.id,
        `sms: ${reason}; email: ${
          emailResult.status === "sent" ||
          emailResult.status === "queued" ||
          emailResult.status === "delivered"
            ? emailResult.status
            : ("reason" in emailResult ? emailResult.reason : undefined) ?? "unknown"
        }`,
      );
    }
  }

  const eventConversationId =
    smsResult.conversationId ?? deliveryConversationId;
  if (eventConversationId) {
    try {
      const customerActorId = await resolveCustomerActorId(
        eventConversationId,
        tenantId,
      );
      await prisma.conversationEvent.create({
        data: {
          tenantId,
          conversationId: eventConversationId,
          customerActorId,
          kind: isReceipt ? "invoice_paid" : "invoice_sent",
          summary: isReceipt
            ? `Paid receipt ${invoice.invoiceNumber} for ${invoice.customerName} - ${formatted}`
            : `Invoice ${invoice.invoiceNumber} for ${invoice.customerName} - ${formatted}`,
          metadata: buildThreadCardMetadata({
            token: invoice.token,
            number: invoice.invoiceNumber,
            title: invoice.customerName,
            customerName: invoice.customerName,
            address: invoice.customerAddress,
            note: invoice.notes,
            includes,
            totalCents: invoice.totalCents,
            publicUrl: publicPageUrl,
            pdfUrl,
            entityKind: "invoice",
            entityId: invoice.id,
          }) as Prisma.InputJsonValue,
        },
      });
    } catch (err) {
      logger.warn("inbox.send_invoice.event_failed", {
        err: String(err),
        tenantId,
      });
    }
  }

  // Nothing is owed on a receipt, so never start the reminder chain for one.
  if (!isReceipt) {
    await inngest
      .send({
        name: "comms/invoice.created",
        data: {
          invoiceId: invoice.id,
          invoiceNumber: invoice.invoiceNumber,
          tenantId,
          customerEmail,
          threadId: emailThreadId,
        },
      })
      .catch((err) =>
        logger.warn("inbox.send_invoice.emit_failed", { err: String(err) }),
      );
  }

  const receipt =
    isReceipt
      ? undefined
      : await maybePersistSendReceipt({
          tenantId,
          taskId: invoiceTask?.id,
          kind: "invoice",
          entityId: invoice.id,
          customerName: invoice.customerName,
          totalCents: invoice.totalCents,
          delivery,
        });

  return withDeliveries({
    token: invoice.token,
    publicUrl: publicPageUrl,
    totalCents: invoice.totalCents,
    status: invoice.status,
    customerName: invoice.customerName,
    delivery,
    ...(receipt ? { receipt } : {}),
  });
}
