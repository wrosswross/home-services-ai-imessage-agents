// A send request sends. Every way an owner asks Vinny to send a
// quote or invoice ("send it", "bill her", a yes to the auto-send question,
// a reminder on a draft) comes through here, so there is one send path:
//   E3 exceptions -> E4 missing contact -> the gateway, owner-requested,
//   held 60 seconds so "cancel" can stop it.
// The document stays a draft during the hold; the gateway's document
// transport delivers it and marks it sent when the hold is up.

import { buildDocumentPublicUrl } from "@/lib/documents/document-delivery";
import { gatewayDeps } from "@/lib/gateway/deps";
import { cancelHintDue } from "@/lib/sending/cancel-hint";
import { sendToCustomer, type GatewayDeps } from "@/lib/gateway/send-to-customer";
import { tryNormalizePhone } from "@/lib/identity/normalize";
import {
  assertDocumentWithinPlan,
  DocumentLimitReachedError,
  documentLimitToolResult,
} from "@/lib/inbox/document-plan-limit";
import { clearPendingDocumentSend } from "@/lib/inbox/pending-document-send";
import { logger } from "@/lib/logger";
import { UNSENDABLE_STATUSES } from "@/lib/sending/not-sendable";
import {
  checkSendExceptions,
  describeSendExceptions,
  type SendException,
} from "@/lib/sending/send-exceptions";
import {
  loadSendableDocument,
  type DocumentKind,
  type SendableDocument,
} from "@/lib/sending/sendable-document";

export const SEND_HOLD_SECONDS = 60;

/** Links Vinny gives the owner to look at: opening one never counts as the customer's view. */
export function ownerPreviewUrl(kind: DocumentKind, token: string): string {
  return `${buildDocumentPublicUrl(kind, token)}?preview=1`;
}

/**
 * Links the owner is told to forward are the customer's link, so the
 * customer opening it counts as sent and "I'll track it" holds.
 */
export function forwardableUrl(kind: DocumentKind, token: string): string {
  return buildDocumentPublicUrl(kind, token);
}

export type QueueDocumentSendResult =
  | { status: "queued"; doc: SendableDocument; sendAt: Date; channel: "sms" | "email" }
  | { status: "already_queued"; doc: SendableDocument }
  | { status: "already_sent"; doc: SendableDocument }
  | { status: "ask_first"; doc: SendableDocument; exceptions: SendException[] }
  | { status: "no_contact"; doc: SendableDocument }
  | { status: "not_sendable"; doc: SendableDocument }
  | { status: "autopay_pending"; doc: SendableDocument }
  | { status: "plan_limit"; doc: SendableDocument; error: DocumentLimitReachedError }
  | { status: "not_found" }
  | { status: "failed"; doc: SendableDocument; reason: string };

const SENT_STATUSES = new Set(["sent", "viewed", "overdue", "accepted", "declined"]);

export async function queueDocumentSend(
  input: {
    tenantId: string;
    conversationId: string | null;
    kind: DocumentKind;
    document: { token: string } | { id: string };
    /** The owner already answered the E3 question with a yes. */
    confirmed?: boolean;
    /** A resend of a sent document (a reminder); skips "already sent". */
    resend?: boolean;
  },
  deps: GatewayDeps = gatewayDeps,
): Promise<QueueDocumentSendResult> {
  const doc = await loadSendableDocument(input.tenantId, input.kind, input.document);
  if (!doc) return { status: "not_found" };
  if (UNSENDABLE_STATUSES.has(doc.status)) return { status: "not_sendable", doc };
  // Said now, not as a "didn't go out" a minute later: the transport refuses it too.
  if (doc.autopayPending) return { status: "autopay_pending", doc };
  if (!input.resend && SENT_STATUSES.has(doc.status)) return { status: "already_sent", doc };

  // E4 before E3: with no way to reach them, the owner needs the link, not a question.
  const phone = doc.customerPhone ? tryNormalizePhone(doc.customerPhone) : null;
  const email = doc.customerEmail?.includes("@") ? doc.customerEmail : null;
  if (!phone && !email) return { status: "no_contact", doc };

  if (!input.confirmed && !input.resend) {
    const exceptions = await checkSendExceptions(input.tenantId, doc).catch((err) => {
      // A failed check must not block a send the owner asked for.
      logger.warn("send.exceptions_check_failed", { tenantId: input.tenantId, err: String(err) });
      return [] as SendException[];
    });
    if (exceptions.length > 0) return { status: "ask_first", doc, exceptions };
  }

  // Free plan cap: say so now, not a minute later. A document that already
  // counted passes straight through (the transport re-checks at send time).
  if (!input.resend) {
    try {
      await assertDocumentWithinPlan(input.tenantId, doc.kind, doc.id);
    } catch (err) {
      if (err instanceof DocumentLimitReachedError) {
        if (input.conversationId) await clearPendingDocumentSend(input.conversationId).catch(() => undefined);
        return { status: "plan_limit", doc, error: err };
      }
      throw err;
    }
  }

  const channel: "sms" | "email" = phone ? "sms" : "email";
  const label = doc.kind === "invoice" ? `Invoice ${doc.number ?? ""}`.trim() : "Quote";
  const gw = await sendToCustomer(
    {
      tenantId: input.tenantId,
      kind: doc.kind,
      channel,
      to: (phone ?? email)!,
      body: `${label} for ${doc.customerName}: ${buildDocumentPublicUrl(doc.kind, doc.token)}`,
      conversationId: input.conversationId,
      customerId: doc.customerId,
      bookingId: doc.bookingId,
      // One live send per document version: a second "send it" is a no-op.
      slot: `${doc.kind}:${doc.id}:${doc.totalCents}${input.resend ? ":resend" : ""}`,
      ownerRequested: true,
      holdSeconds: SEND_HOLD_SECONDS,
      document: { type: doc.kind, id: doc.id },
    },
    deps,
  );
  if (input.conversationId) await clearPendingDocumentSend(input.conversationId).catch(() => undefined);

  if (gw.status === "deferred" && gw.reason === "duplicate_pending") return { status: "already_queued", doc };
  if (gw.status === "deferred") {
    return { status: "queued", doc, sendAt: gw.sendAt ? new Date(gw.sendAt) : new Date(), channel };
  }
  if (gw.status === "suppressed" && (gw.reason === "duplicate" || gw.reason === "duplicate_pending")) {
    return { status: "already_queued", doc };
  }
  if (gw.status === "sent") return { status: "queued", doc, sendAt: new Date(), channel };
  return { status: "failed", doc, reason: gw.reason };
}

/** The tool result for a send or reminder on a visit Village is charging to the saved card. */
export function describeAutopayPending(doc: SendableDocument): string {
  return (
    `OK: nothing sent. ${doc.customerName}'s visit is being charged to the card on file, ` +
    `so there's no invoice or reminder to send; ${doc.customerName} gets a receipt when it goes through. ` +
    "Tell the owner that in one line."
  );
}

const dollars = (cents: number) => `$${(cents / 100).toFixed(cents % 100 === 0 ? 0 : 2)}`;

/**
 * describeQueuedSend for a thread: mentions cancel only the first time this
 * week (cancel-hint.ts), and only for a send that was actually queued.
 */
export async function describeQueuedSendForThread(
  result: QueueDocumentSendResult,
  conversationId: string | null,
): Promise<string> {
  const cancelHint = result.status === "queued" ? await cancelHintDue(conversationId) : true;
  return describeQueuedSend(result, { cancelHint });
}

/** The tool result for a send request, in the RESULT shape the prompt reads. */
export function describeQueuedSend(
  result: QueueDocumentSendResult,
  opts: { cancelHint?: boolean } = {},
): string {
  const cancelHint = opts.cancelHint !== false;
  if (result.status === "not_found") {
    return "FAILED: that document wasn't found. Nothing was sent. Tell the owner and do not claim it was sent.";
  }
  const { doc } = result;
  const what = `${doc.kind === "invoice" ? `invoice${doc.number ? ` ${doc.number}` : ""}` : "quote"} for ${doc.customerName} (${dollars(doc.totalCents)})`;
  const link = forwardableUrl(doc.kind, doc.token);
  switch (result.status) {
    case "queued":
      return (
        `OK: the ${what} goes to ${doc.customerName} by ${result.channel === "sms" ? "text" : "email"} in about a minute.\n` +
        `RESULT: ${JSON.stringify({ ok: true, queued: true, holdSeconds: SEND_HOLD_SECONDS, kind: doc.kind, customerName: doc.customerName })}\n` +
        (cancelHint
          ? `Reply in one line with what is going out and that "cancel" stops it within the minute ` +
            `(e.g. "Sending ${doc.customerName} the ${dollars(doc.totalCents)} ${doc.kind} in a minute. Say cancel to stop it."). `
          : `Reply in one line with what is going out (e.g. "Sending ${doc.customerName} the ${dollars(doc.totalCents)} ${doc.kind} in a minute."). ` +
            "Don't mention cancel; they were told this week. ") +
        "Do not say it was delivered yet."
      );
    case "already_queued":
      return `OK: the ${what} is already on its way (sent once). Nothing new was queued. Say so in a few words.`;
    case "already_sent":
      return (
        `OK: the ${what} was already sent. Nothing new went out. ` +
        "If they want it sent again as a nudge, use send_payment_reminder (invoices) instead."
      );
    case "ask_first":
      return describeSendExceptions(doc, result.exceptions);
    case "no_contact":
      // Never stall. Hand the owner the link in the same message.
      return (
        `FAILED: no phone or email on file for ${doc.customerName}, so nothing was sent.\n` +
        `Link: ${link}\n` +
        `Reply in one message: ask for ${doc.customerName}'s number or email, and say they can forward the link themselves and you'll track it ` +
        `(e.g. "I don't have ${doc.customerName}'s number. Text it to me, or forward this link yourself and I'll track it: ${link}"). ` +
        "If several documents are missing contacts, put every link in that one message."
      );
    case "plan_limit":
      return documentLimitToolResult(result.error, { customerName: doc.customerName, token: doc.token });
    case "not_sendable":
      return `FAILED: the ${what} was ${doc.status === "withdrawn" ? "withdrawn" : "voided"}, so it can't be sent. Say so and offer to make a new one.`;
    case "autopay_pending":
      return describeAutopayPending(doc);
    case "failed":
      return (
        `FAILED: the ${what} could not be queued (${result.reason}). Nothing was sent.\n` +
        `Link: ${link}\nTell the owner it didn't go out and offer the link.`
      );
  }
}
