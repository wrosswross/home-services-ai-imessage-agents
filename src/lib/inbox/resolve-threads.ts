// Batch-resolve customer phone numbers to existing homeowner_dm conversation
// ids for a tenant. Used by:
//   1. POST /api/inbox/threads/resolve: the village dashboard jobs list turns
//      "Message customer" deep links into comms conversation ids the Inbox can
//      actually open (replacing the legacy public.messaging_conversations map).
//   2. send-document.ts: when the dashboard sends a quote/invoice without an
//      explicit conversation, we still want the inline card to thread into the
//      customer's existing conversation when one exists.
//
// Read-only: this NEVER creates a conversation. Callers that must cold-start a
// thread for a brand-new contact use the dispatch-to-customer machinery instead.

import { prisma } from "@/lib/prisma";
import { tryNormalizePhone } from "@/lib/identity/normalize";

/**
 * Resolve a set of phone numbers (any format) to the newest existing
 * homeowner_dm conversation id for each, scoped to `tenantId`.
 *
 * Returns a plain object keyed by the E.164 phone → conversationId. Phones with
 * no existing conversation are simply absent from the result. One query total.
 */
export async function resolveConversationIdsByPhone(
  tenantId: string,
  phones: string[],
): Promise<Record<string, string>> {
  // Normalize + de-dupe the input phones to E.164; skip anything unparseable.
  const normalized = Array.from(
    new Set(
      phones
        .map((p) => tryNormalizePhone(p))
        .filter((p): p is string => Boolean(p)),
    ),
  );
  if (normalized.length === 0) return {};

  const conversations = await prisma.conversation.findMany({
    where: {
      tenantId,
      mode: "homeowner_dm",
      participants: {
        some: { phoneE164: { in: normalized }, removedAt: null },
      },
    },
    select: {
      id: true,
      participants: {
        where: { removedAt: null, phoneE164: { in: normalized } },
        select: { phoneE164: true },
      },
    },
    // Newest activity first so the first hit per phone is the freshest thread.
    orderBy: [{ lastInboundAt: "desc" }, { createdAt: "desc" }],
  });

  const resolved: Record<string, string> = {};
  for (const conversation of conversations) {
    for (const participant of conversation.participants) {
      if (participant.phoneE164 && !(participant.phoneE164 in resolved)) {
        resolved[participant.phoneE164] = conversation.id;
      }
    }
  }
  return resolved;
}

/**
 * Convenience single-phone resolver. Returns the newest homeowner_dm
 * conversation id for the given phone, or null when none exists.
 */
export async function resolveConversationIdByPhone(
  tenantId: string,
  phone: string | null | undefined,
): Promise<string | null> {
  if (!phone) return null;
  const normalized = tryNormalizePhone(phone);
  if (!normalized) return null;
  const resolved = await resolveConversationIdsByPhone(tenantId, [normalized]);
  return resolved[normalized] ?? null;
}

/**
 * Resolve the preferred thread for a document delivery.
 * Active customer groups win even when a newer homeowner DM also exists.
 */
export async function resolveDocumentConversationIdByPhone(
  tenantId: string,
  phone: string | null | undefined,
): Promise<string | null> {
  if (!phone) return null;
  const normalized = tryNormalizePhone(phone);
  if (!normalized) return null;

  const conversations = await prisma.conversation.findMany({
    where: {
      tenantId,
      OR: [
        { mode: "customer_group", active: true },
        { mode: "homeowner_dm" },
      ],
      participants: {
        some: { phoneE164: normalized, removedAt: null },
      },
    },
    select: { id: true, mode: true },
    orderBy: [{ lastInboundAt: "desc" }, { createdAt: "desc" }],
  });

  return (
    conversations.find((conversation) => conversation.mode === "customer_group")
      ?.id ??
    conversations.find((conversation) => conversation.mode === "homeowner_dm")
      ?.id ??
    null
  );
}
