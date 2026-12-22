// Per-customer message history for the village dashboard client detail drawer.
//
// Given a customer's phone and/or email (as the tenant knows them), find that
// customer's recent homeowner_dm conversations for the tenant and return a
// compact summary of each thread plus its last few messages. Read-only.
//
// Used by:
//   GET /api/inbox/customers/threads: the village app BFF proxies the
//   provider's client-detail drawer request here (internal-signature auth).
//
// Matching mirrors resolve-threads.ts: we locate conversations by their
// participants' phoneE164 / email (not by Actor rows), scoped to the tenant.
// One query total: messages are fetched inline with a per-conversation
// `take`, so there is no N+1 over messages.

import { EXCLUDE_TAPBACK_ROWS } from "@/lib/presence/reaction-policy";
import { prisma } from "@/lib/prisma";
import { tryNormalizePhone } from "@/lib/identity/normalize";

/** How many conversations we surface in the drawer. */
export const MAX_CUSTOMER_THREADS = 3;
/** How many recent messages we return per conversation. */
export const MAX_MESSAGES_PER_THREAD = 5;
/** Max characters of body we expose per message snippet. */
export const SNIPPET_MAX_CHARS = 200;

export interface CustomerThreadMessage {
  id: string;
  direction: "inbound" | "outbound";
  // "app" never appears here in practice (app sessions are provider_dm, not
  // customer/crew threads) but the Message.channel enum includes it.
  channel: "sms" | "email" | "app";
  /** Trimmed body/bodyText, capped at SNIPPET_MAX_CHARS. */
  snippet: string;
  createdAt: string; // ISO 8601 (UTC)
  status: string;
}

export interface CustomerThreadSummary {
  id: string;
  mode: string;
  /** Newest message timestamp (ISO), falling back to conversation activity. */
  lastMessageAt: string | null;
  /** Up to MAX_MESSAGES_PER_THREAD messages, oldest → newest. */
  messages: CustomerThreadMessage[];
}

export interface CustomerThreadsResult {
  threads: CustomerThreadSummary[];
}

/** Lowercase + trim an email for exact participant matching; null if empty. */
function tryNormalizeEmail(input: string | null | undefined): string | null {
  const trimmed = input?.trim().toLowerCase();
  return trimmed && trimmed.includes("@") ? trimmed : null;
}

function toSnippet(body: string | null, bodyText: string | null): string {
  const raw = (body ?? bodyText ?? "").trim();
  return raw.length > SNIPPET_MAX_CHARS
    ? raw.slice(0, SNIPPET_MAX_CHARS)
    : raw;
}

/**
 * Find a customer's recent homeowner_dm threads for `tenantId`, matched by
 * phone and/or email. Returns at most MAX_CUSTOMER_THREADS threads, newest
 * first, each with its last few messages (oldest → newest for display).
 *
 * Returns `{ threads: [] }` when neither a valid phone nor email is supplied.
 */
export async function findCustomerThreads(
  tenantId: string,
  contact: { phone?: string | null; email?: string | null },
): Promise<CustomerThreadsResult> {
  const phone = tryNormalizePhone(contact.phone ?? "");
  const email = tryNormalizeEmail(contact.email);

  // Match a participant by phone OR email. Without either we cannot identify
  // the customer, so short-circuit to an empty result.
  const participantOr: Array<{ phoneE164?: string; email?: string }> = [];
  if (phone) participantOr.push({ phoneE164: phone });
  if (email) participantOr.push({ email });
  if (participantOr.length === 0) return { threads: [] };

  const conversations = await prisma.conversation.findMany({
    where: {
      tenantId,
      mode: "homeowner_dm",
      participants: {
        some: { removedAt: null, OR: participantOr },
      },
    },
    select: {
      id: true,
      mode: true,
      lastInboundAt: true,
      lastOutboundAt: true,
      createdAt: true,
      messages: {
        where: EXCLUDE_TAPBACK_ROWS,
        // Newest first so `take` returns the most recent messages; we reverse
        // to oldest → newest below for natural top-to-bottom reading.
        orderBy: { createdAt: "desc" },
        take: MAX_MESSAGES_PER_THREAD,
        select: {
          id: true,
          direction: true,
          channel: true,
          body: true,
          bodyText: true,
          status: true,
          createdAt: true,
        },
      },
    },
    // Newest activity first so the freshest thread leads the drawer.
    orderBy: [
      { lastInboundAt: "desc" },
      { lastOutboundAt: "desc" },
      { createdAt: "desc" },
    ],
    take: MAX_CUSTOMER_THREADS,
  });

  const threads: CustomerThreadSummary[] = conversations.map((conversation) => {
    // messages arrive newest-first; the first is the last message.
    const newest = conversation.messages[0]?.createdAt;
    const activityFallback =
      conversation.lastInboundAt ??
      conversation.lastOutboundAt ??
      conversation.createdAt;
    const lastMessageAt = (newest ?? activityFallback) ?? null;

    const messages: CustomerThreadMessage[] = conversation.messages
      .slice()
      .reverse()
      .map((message) => ({
        id: message.id,
        direction: message.direction,
        channel: message.channel,
        snippet: toSnippet(message.body, message.bodyText),
        createdAt: message.createdAt.toISOString(),
        status: message.status,
      }));

    return {
      id: conversation.id,
      mode: conversation.mode,
      lastMessageAt: lastMessageAt ? lastMessageAt.toISOString() : null,
      messages,
    };
  });

  return { threads };
}
