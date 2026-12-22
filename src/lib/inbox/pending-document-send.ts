// Persist a quote/invoice Token awaiting provider "send it" confirmation so
// SMS affirmations dispatch without a second full agent tool loop. The send
// itself goes through queueDocumentSend.

import { mergeCollectedFacts, loadCollectedFacts } from "@/lib/calendar/calendar-facts";
import {
  classifyConfirmation,
  firstNameOf,
  otherCustomerFirstNames,
} from "@/lib/inbox/confirmation-guard";
import { documentLimitOwnerText } from "@/lib/inbox/document-plan-limit";
import { findInFlightCustomerGroup } from "@/lib/inbox/in-flight-customer-group";
import { logger } from "@/lib/logger";
import { prisma } from "@/lib/prisma";
import type { Ctx } from "@/lib/resolver";
import { saveAutoSendDocuments } from "@/lib/sending/auto-send-preference";
import { cancelHintDue } from "@/lib/sending/cancel-hint";
import { describeQueuedSend, forwardableUrl, queueDocumentSend } from "@/lib/sending/queue-document-send";
import { exceptionQuestion } from "@/lib/sending/send-exceptions";

export const PENDING_DOCUMENT_SEND_FACT_KEY = "pending_document_send";

export type PendingDocumentSend = {
  kind: "quote" | "invoice";
  token: string;
  documentId: string;
  customerName: string;
  createdAt: string;
  /** The question asked was the one-time auto-send question. */
  askedAutoSend?: boolean;
  /** The question asked was an exception check; a yes confirms it. */
  askedException?: boolean;
  /** A paid receipt: sent only when the owner says to send it, never on a bare ok. */
  receipt?: boolean;
};

export async function getPendingDocumentSend(
  providerConversationId: string,
): Promise<PendingDocumentSend | null> {
  const facts = await loadCollectedFacts(providerConversationId);
  const raw = facts[PENDING_DOCUMENT_SEND_FACT_KEY];
  if (!raw || typeof raw !== "object") return null;
  const p = raw as Record<string, unknown>;
  if (
    (p.kind !== "quote" && p.kind !== "invoice") ||
    typeof p.token !== "string" ||
    typeof p.documentId !== "string"
  ) {
    return null;
  }
  return {
    kind: p.kind,
    token: p.token,
    documentId: p.documentId,
    customerName:
      typeof p.customerName === "string" ? p.customerName : "the customer",
    createdAt: typeof p.createdAt === "string" ? p.createdAt : new Date().toISOString(),
    ...(p.askedAutoSend === true ? { askedAutoSend: true } : {}),
    ...(p.askedException === true ? { askedException: true } : {}),
    ...(p.receipt === true ? { receipt: true } : {}),
  };
}

export async function setPendingDocumentSend(
  providerConversationId: string,
  pending: PendingDocumentSend,
): Promise<void> {
  await mergeCollectedFacts(providerConversationId, {
    [PENDING_DOCUMENT_SEND_FACT_KEY]: pending,
  });
}

export async function clearPendingDocumentSend(
  providerConversationId: string,
): Promise<void> {
  const facts = await loadCollectedFacts(providerConversationId);
  if (!(PENDING_DOCUMENT_SEND_FACT_KEY in facts)) return;
  const next = { ...facts };
  delete next[PENDING_DOCUMENT_SEND_FACT_KEY];
  await prisma.conversationContext.upsert({
    where: { conversationId: providerConversationId },
    create: { conversationId: providerConversationId, collectedFacts: next as never },
    update: { collectedFacts: next as never },
  });
}

export function buildPendingDocumentSendContextBlock(
  pending: PendingDocumentSend,
): string {
  const label = pending.kind === "quote" ? "quote" : "invoice";
  return [
    `## Pending ${label} (awaiting send confirmation)`,
    `A ${label} for ${pending.customerName} is ready (Token: ${pending.token}).`,
    "Only treat a short standalone yes / send it / ok as approval. If the provider's message is about anything else, or names a different customer, do not send this; drop it and handle their message. " +
      "Thanks or got it is NOT a send.",
  ].join("\n");
}

export type PendingDocumentSendResult = {
  text: string;
  toolCalls: Array<{ id: string; name: string; input: unknown; result: string }>;
};

/** Thanks-type acknowledgements: never a yes (E2 made "ok" and "sure" count). */
const THANKS_ONLY_RE = /^(?:thanks|thank you|thx|ty|got it|cool thanks|ok thanks|okay thanks)[.!]*$/i;
const NO_RE = /^\s*(?:no|nope|nah|not yet|no thanks|don'?t|do not|not now)\b/i;
/** Says to send in so many words; needed once a bare ok could mean something else. */
const EXPLICIT_SEND_RE = /\b(?:send|go ahead|ship it|bill (?:her|him|them))\b/i;

/**
 * A bare ok / sure / 👍 answers the send question only while it is the last
 * thing Vinny asked: the reply that carried the question is the one outbound
 * since the draft. After another exchange, "ok" is about something else.
 */
async function sendQuestionStillOpen(conversationId: string, since: string): Promise<boolean> {
  const sinceDate = new Date(since);
  if (Number.isNaN(sinceDate.getTime())) return false;
  const outbound = await prisma.message.count({
    where: { conversationId, direction: "outbound", createdAt: { gt: sinceDate } },
  });
  return outbound <= 1;
}

const dollars = (cents: number) => `$${(cents / 100).toFixed(cents % 100 === 0 ? 0 : 2)}`;

/**
 * The owner's yes to "send it?" (or to the one-time
 * auto-send question) queues the send with its 60-second hold. Any yes
 * counts, "ok" and a thumbs-up included: the hold makes a wrong yes cheap.
 */
export async function tryExecutePendingDocumentSend(
  ctx: Ctx,
  providerMessage: string,
): Promise<PendingDocumentSendResult | null> {
  const pending = await getPendingDocumentSend(ctx.conversationId);
  if (!pending) return null;

  const message = providerMessage.trim();
  if (THANKS_ONLY_RE.test(message)) return null;

  const explicit = EXPLICIT_SEND_RE.test(message);
  if (!explicit) {
    if (pending.receipt) return null;
    const open = await sendQuestionStillOpen(ctx.conversationId, pending.createdAt).catch(() => false);
    if (!open) return null;
  }

  // A "no" answers the auto-send question only while it is still the open question.
  if (
    pending.askedAutoSend &&
    NO_RE.test(message) &&
    message.split(/\s+/).length <= 4 &&
    (await sendQuestionStillOpen(ctx.conversationId, pending.createdAt).catch(() => false))
  ) {
    await saveAutoSendDocuments(ctx.tenantId, false);
    await setPendingDocumentSend(ctx.conversationId, { ...pending, askedAutoSend: false });
    return {
      text: "Got it, I'll check with you before sending. Say send when you want this one to go.",
      toolCalls: [],
    };
  }

  const inFlight = await findInFlightCustomerGroup(ctx.tenantId);
  const pendingFirst = firstNameOf(pending.customerName);
  const decision = classifyConfirmation(message, {
    pendingCustomerFirstName: pendingFirst,
    otherCustomerFirstNames: otherCustomerFirstNames(
      pendingFirst,
      inFlight?.customerFirstName ?? firstNameOf(inFlight?.customerDisplayName),
    ),
    pendingCreatedAt: pending.createdAt,
  });

  if (!decision.fire) {
    if (decision.reason === "names_other_customer" || decision.reason === "expired") {
      await clearPendingDocumentSend(ctx.conversationId);
      logger.info("pending_confirm.dropped", {
        kind: "document",
        reason: decision.reason,
        tenantId: ctx.tenantId,
        conversationId: ctx.conversationId,
      });
    }
    return null;
  }

  if (pending.askedAutoSend) await saveAutoSendDocuments(ctx.tenantId, true);
  const toolName = pending.kind === "quote" ? "send_quote" : "send_invoice";
  const result = await queueDocumentSend({
    tenantId: ctx.tenantId,
    conversationId: ctx.conversationId,
    kind: pending.kind,
    document: { id: pending.documentId },
    confirmed: pending.askedException === true,
  });
  const cancelHint = result.status === "queued" ? await cancelHintDue(ctx.conversationId) : true;
  const toolCalls = [
    {
      id: `pending_${toolName}_${pending.documentId}`,
      name: toolName,
      input: { token: pending.token },
      result: describeQueuedSend(result, { cancelHint }),
    },
  ];
  const remember = pending.askedAutoSend ? " I'll send them as soon as I make them from now on." : "";

  switch (result.status) {
    case "queued":
      // queueDocumentSend cleared the pending fact.
      return {
        text: `Sending ${result.doc.customerName} the ${dollars(result.doc.totalCents)} ${result.doc.kind} in a minute.${cancelHint ? " Say cancel to stop it." : ""}${remember}`,
        toolCalls,
      };
    case "already_queued":
      return { text: `That's already on its way to ${result.doc.customerName}.`, toolCalls };
    case "already_sent":
      await clearPendingDocumentSend(ctx.conversationId);
      return { text: `That already went to ${result.doc.customerName}.`, toolCalls };
    case "ask_first":
      await setPendingDocumentSend(ctx.conversationId, {
        ...pending,
        askedAutoSend: false,
        askedException: true,
        createdAt: new Date().toISOString(),
      });
      return { text: `${exceptionQuestion(result.doc, result.exceptions)}${remember}`, toolCalls };
    case "no_contact": {
      await clearPendingDocumentSend(ctx.conversationId);
      const link = forwardableUrl(result.doc.kind, result.doc.token);
      return {
        text: `I don't have ${result.doc.customerName}'s number or email. Text it to me, or forward this link yourself and I'll track it: ${link}`,
        toolCalls,
      };
    }
    case "plan_limit":
      return { text: documentLimitOwnerText(result.error, pending.customerName), toolCalls };
    default:
      logger.error("pending_document_send.failed", {
        tenantId: ctx.tenantId,
        kind: pending.kind,
        documentId: pending.documentId,
        status: result.status,
      });
      return {
        text: `I couldn't send that ${pending.kind} just now. Try again in a minute or send it from the Inbox.`,
        toolCalls,
      };
  }
}
