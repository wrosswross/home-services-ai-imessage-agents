// Persist a crew relay awaiting provider approval so SMS/app "yes" dispatches
// without re-asking (mirrors pending-relay for customers).

import { createHash } from "node:crypto";

import { mergeCollectedFacts, loadCollectedFacts } from "@/lib/calendar/calendar-facts";
import { dispatchToCrew } from "@/lib/delivery/dispatch-to-crew";
import { isAffirmativeConfirmation } from "@/lib/inbox/pending-relay";
import { localizeProviderCopy } from "@/lib/locale/localize-provider-copy";
import { loadProviderPreferredLanguage } from "@/lib/locale/preferred-language";
import { logger } from "@/lib/logger";
import { prisma } from "@/lib/prisma";
import type { Ctx } from "@/lib/resolver";

export const PENDING_CREW_RELAY_FACT_KEY = "pending_crew_relay";

export type PendingCrewRelay = {
  crewMemberId: string;
  crewActorId: string | null;
  crewDisplayName: string;
  crewFirstName: string;
  toPhoneE164: string;
  body: string;
  createdAt: string;
};

export async function getPendingCrewRelay(
  providerConversationId: string,
): Promise<PendingCrewRelay | null> {
  const facts = await loadCollectedFacts(providerConversationId);
  const raw = facts[PENDING_CREW_RELAY_FACT_KEY];
  if (!raw || typeof raw !== "object") return null;
  const p = raw as Record<string, unknown>;
  if (
    typeof p.crewMemberId !== "string" ||
    typeof p.body !== "string" ||
    typeof p.toPhoneE164 !== "string"
  ) {
    return null;
  }
  return {
    crewMemberId: p.crewMemberId,
    crewActorId: typeof p.crewActorId === "string" ? p.crewActorId : null,
    crewDisplayName:
      typeof p.crewDisplayName === "string" ? p.crewDisplayName : "Crew",
    crewFirstName:
      typeof p.crewFirstName === "string" ? p.crewFirstName : "the crew member",
    toPhoneE164: p.toPhoneE164,
    body: p.body,
    createdAt: typeof p.createdAt === "string" ? p.createdAt : new Date().toISOString(),
  };
}

export async function setPendingCrewRelay(
  providerConversationId: string,
  pending: PendingCrewRelay,
): Promise<void> {
  await mergeCollectedFacts(providerConversationId, {
    [PENDING_CREW_RELAY_FACT_KEY]: pending,
  });
}

export async function clearPendingCrewRelay(
  providerConversationId: string,
): Promise<void> {
  const facts = await loadCollectedFacts(providerConversationId);
  if (!(PENDING_CREW_RELAY_FACT_KEY in facts)) return;
  const next = { ...facts };
  delete next[PENDING_CREW_RELAY_FACT_KEY];
  await prisma.conversationContext.upsert({
    where: { conversationId: providerConversationId },
    create: { conversationId: providerConversationId, collectedFacts: next as never },
    update: { collectedFacts: next as never },
  });
}

/** Injected into the provider agent prompt when a crew send is waiting. */
export function buildPendingCrewRelayContextBlock(pending: PendingCrewRelay): string {
  return [
    "## Pending crew message (awaiting your approval)",
    `Waiting for you to confirm a message to ${pending.crewDisplayName}.`,
    `- Crew: ${pending.crewDisplayName}`,
    `- Channel: sms (1:1 to their phone)`,
    `- Message to send: "${pending.body}"`,
    "",
    "If the provider says yes, yeah, send it, please do, or similar, dispatch THIS message immediately.",
    "Do NOT ask again. Use relay_to_crew with urgent=true and the same crew member and message,",
    "or the system may auto-send before you reply.",
  ].join("\n");
}

/** Dispatch a stored pending crew relay after provider confirms. */
export async function tryExecutePendingCrewRelay(
  ctx: Ctx,
  providerMessage: string,
): Promise<string | null> {
  if (!isAffirmativeConfirmation(providerMessage)) return null;

  const pending = await getPendingCrewRelay(ctx.conversationId);
  if (!pending) return null;

  const providerLanguage = await loadProviderPreferredLanguage(
    ctx.tenantId,
    ctx.conversationId,
  );

  const idempotencyKey = `relay-crew:${ctx.tenantId}:${pending.crewMemberId}:${createHash("sha256").update(pending.body).digest("hex").slice(0, 16)}`;

  await prisma.conversationEvent.create({
    data: {
      tenantId: ctx.tenantId,
      conversationId: ctx.conversationId,
      customerActorId: pending.crewActorId,
      kind: "provider_relay",
      summary: `Provider confirmed relay to crew ${pending.crewFirstName}: "${pending.body}"`,
      metadata: {
        channel: "sms",
        confirmedViaSms: true,
        target: "crew",
        crewMemberId: pending.crewMemberId,
      },
    },
  });

  const dispatch = await dispatchToCrew({
    tenantId: ctx.tenantId,
    crewMemberId: pending.crewMemberId,
    toPhoneE164: pending.toPhoneE164,
    body: pending.body,
    crewActorId: pending.crewActorId,
    idempotencyKey,
  });

  await clearPendingCrewRelay(ctx.conversationId);

  if (!dispatch.ok) {
    return `Could not reach ${pending.crewFirstName} (${dispatch.reason}). Nothing was sent.`;
  }

  logger.info("pending_crew_relay.confirmed_and_sent", {
    tenantId: ctx.tenantId,
    crewMemberId: pending.crewMemberId,
    channel: dispatch.channel,
  });

  return localizeProviderCopy("relay_confirmed_sent", providerLanguage, {
    name: pending.crewFirstName,
    channel: `${dispatch.channel} (1:1 SMS)`,
  });
}
