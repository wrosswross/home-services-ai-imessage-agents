// Persist a customer relay awaiting provider approval so SMS "yes" dispatches
// without re-asking, and the Needs You task timeline can show the pending send.

import { createHash } from "node:crypto";

import { mergeCollectedFacts, loadCollectedFacts } from "@/lib/calendar/calendar-facts";
import { dispatchToCustomer } from "@/lib/delivery/dispatch-to-customer";
import {
  classifyConfirmation,
  firstNameOf,
  otherCustomerFirstNames,
} from "@/lib/inbox/confirmation-guard";
import { findInFlightCustomerGroup } from "@/lib/inbox/in-flight-customer-group";
import { finishSideCustomerTask } from "@/lib/inbox/return-to-active-customer";
import { syncRelayOutcomeToTask } from "@/lib/inbox/task-sync";
import { localizeProviderCopy } from "@/lib/locale/localize-provider-copy";
import { loadProviderPreferredLanguage } from "@/lib/locale/preferred-language";
import { logger } from "@/lib/logger";
import { prisma } from "@/lib/prisma";
import type { Ctx } from "@/lib/resolver";

export const PENDING_RELAY_FACT_KEY = "pending_relay";

export type PendingRelay = {
  customerActorId: string;
  customerDisplayName: string;
  customerFirstName: string;
  body: string;
  channel: "sms" | "email";
  referencedConversationId: string | null;
  createdAt: string;
};

const AFFIRMATIVE_RE =
  /^(yes|yeah|yep|yup|sure|ok|okay|please|send it|go ahead|do it|approved?|confirm)\b/i;

/** Provider said yes to a pending relay preview. */
export function isAffirmativeConfirmation(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return false;
  if (AFFIRMATIVE_RE.test(trimmed)) return true;
  // "yeah please do", "yes please", "yes send it"
  return /\b(yes|yeah|yep|sure|ok|please do|send it)\b/i.test(trimmed);
}

export async function getPendingRelay(
  providerConversationId: string,
): Promise<PendingRelay | null> {
  const facts = await loadCollectedFacts(providerConversationId);
  const raw = facts[PENDING_RELAY_FACT_KEY];
  if (!raw || typeof raw !== "object") return null;
  const p = raw as Record<string, unknown>;
  if (
    typeof p.customerActorId !== "string" ||
    typeof p.body !== "string" ||
    (p.channel !== "sms" && p.channel !== "email")
  ) {
    return null;
  }
  return {
    customerActorId: p.customerActorId,
    customerDisplayName:
      typeof p.customerDisplayName === "string" ? p.customerDisplayName : "Customer",
    customerFirstName:
      typeof p.customerFirstName === "string" ? p.customerFirstName : "the customer",
    body: p.body,
    channel: p.channel,
    referencedConversationId:
      typeof p.referencedConversationId === "string" ? p.referencedConversationId : null,
    createdAt: typeof p.createdAt === "string" ? p.createdAt : new Date().toISOString(),
  };
}

export async function setPendingRelay(
  providerConversationId: string,
  pending: PendingRelay,
): Promise<void> {
  await mergeCollectedFacts(providerConversationId, {
    [PENDING_RELAY_FACT_KEY]: pending,
  });
}

export async function clearPendingRelay(providerConversationId: string): Promise<void> {
  const facts = await loadCollectedFacts(providerConversationId);
  if (!(PENDING_RELAY_FACT_KEY in facts)) return;
  const next = { ...facts };
  delete next[PENDING_RELAY_FACT_KEY];
  await prisma.conversationContext.upsert({
    where: { conversationId: providerConversationId },
    create: { conversationId: providerConversationId, collectedFacts: next as never },
    update: { collectedFacts: next as never },
  });
}

/** Injected into the provider agent prompt when a send is waiting for approval. */
export function buildPendingRelayContextBlock(pending: PendingRelay): string {
  return [
    "## Pending customer message (awaiting your approval)",
    `Waiting for you to confirm a message to ${pending.customerDisplayName}.`,
    `- Customer: ${pending.customerDisplayName}`,
    `- Channel: ${pending.channel}`,
    `- Message to send: "${pending.body}"`,
    "",
    "Only treat a short standalone yes / send it as approval. If the provider's message is about anything else, or names a different customer, do not send this; drop it and handle their message.",
  ].join("\n");
}

/** Dispatch a stored pending relay after provider confirms via SMS. */
export async function tryExecutePendingRelay(
  ctx: Ctx,
  providerMessage: string,
  inboundMessageSid?: string | null,
): Promise<string | null> {
  const pending = await getPendingRelay(ctx.conversationId);
  if (!pending) return null;

  const inFlight = await findInFlightCustomerGroup(ctx.tenantId);
  const decision = classifyConfirmation(providerMessage, {
    pendingCustomerFirstName:
      firstNameOf(pending.customerFirstName) ?? firstNameOf(pending.customerDisplayName),
    otherCustomerFirstNames: otherCustomerFirstNames(
      firstNameOf(pending.customerFirstName) ?? firstNameOf(pending.customerDisplayName),
      inFlight?.customerFirstName ?? firstNameOf(inFlight?.customerDisplayName),
    ),
    pendingCreatedAt: pending.createdAt,
  });

  if (!decision.fire) {
    if (decision.reason === "names_other_customer" || decision.reason === "expired") {
      await clearPendingRelay(ctx.conversationId);
      logger.info("pending_confirm.dropped", {
        kind: "relay",
        reason: decision.reason,
        tenantId: ctx.tenantId,
        conversationId: ctx.conversationId,
      });
    }
    return null;
  }

  const providerLanguage = await loadProviderPreferredLanguage(
    ctx.tenantId,
    ctx.conversationId,
  );

  const idempotencyKey = `relay:${ctx.tenantId}:${pending.customerActorId}:${createHash("sha256").update(pending.body).digest("hex").slice(0, 16)}`;

  await prisma.conversationEvent.create({
    data: {
      tenantId: ctx.tenantId,
      conversationId: ctx.conversationId,
      customerActorId: pending.customerActorId,
      kind: "provider_relay",
      summary: `Provider confirmed relay to ${pending.customerFirstName}: "${pending.body}"`,
      metadata: { channel: pending.channel, confirmedViaSms: true },
    },
  });

  const dispatch = await dispatchToCustomer({
    tenantId: ctx.tenantId,
    customerActorId: pending.customerActorId,
    body: pending.body,
    channelPreference: pending.channel,
    idempotencyKey,
    messageType: "customerRelay",
    // The owner's words, relayed: an owner reply on the lead.
    leadActor: "owner",
  });

  await clearPendingRelay(ctx.conversationId);

  if (!dispatch.ok) {
    return `Could not reach ${pending.customerFirstName} (${dispatch.reason}). Nothing was sent.`;
  }

  await syncRelayOutcomeToTask({
    tenantId: ctx.tenantId,
    providerConversationId: ctx.conversationId,
    referencedConversationId: pending.referencedConversationId,
    customerActorId: pending.customerActorId,
    providerMessage: providerMessage,
    outcome: `Sent to ${pending.customerFirstName} via ${dispatch.channel}: "${pending.body}"`,
    inboundMessageSid,
    metadata: { relaySent: true, channel: dispatch.channel },
  });

  logger.info("pending_relay.confirmed_and_sent", {
    tenantId: ctx.tenantId,
    customerActorId: pending.customerActorId,
    channel: dispatch.channel,
  });

  const returnHint = await finishSideCustomerTask(
    ctx.conversationId,
    ctx.tenantId,
    pending.customerActorId,
    pending.customerDisplayName,
  );

  const sentLine = localizeProviderCopy("relay_confirmed_sent", providerLanguage, {
    name: pending.customerFirstName,
    channel: dispatch.channel,
  });
  return returnHint ? `${sentLine}\n${returnHint}` : sentLine;
}
