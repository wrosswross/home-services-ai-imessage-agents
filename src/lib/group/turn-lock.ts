// Per-conversation single-flight lock for group talk turns.
//
// Inngest serializes by sender (`event.data.from`), so two humans in the same
// iMessage group still run in parallel. Groups also skip Redis coalesce by
// product decision: do not concatenate two people's bodies into one inbound.
//
// This lock lets one run own the turn. Later inbounds persist first, then
// fold into the holder, which does a follow-up after it sends. A crashed
// holder expires via TTL so the group cannot wedge.

import { randomUUID } from "node:crypto";
import { Prisma } from "@prisma/client";

import { prisma } from "@/lib/prisma";

export const GROUP_TURN_LOCK_KEY = "__group_turn_lock";

/** Default TTL: 45s so a crashed run cannot hold the group indefinitely. */
export const GROUP_TURN_LOCK_TTL_MS = 45_000;

export type GroupTurnLockAcquired = { acquired: true; token: string };
export type GroupTurnLockMiss = { acquired: false };
export type GroupTurnLockResult = GroupTurnLockAcquired | GroupTurnLockMiss;

export type UnansweredGroupInbound = {
  id: string;
  blooioMessageSid: string | null;
  body: string;
  createdAt: Date;
  authorActorId: string | null;
};

/**
 * Atomic compare-and-set on `comms.conversation_contexts.collected_facts`.
 * Inserts the context row first if the conversation has none yet.
 */
export async function acquireGroupTurnLock(
  conversationId: string,
  opts?: { ttlMs?: number },
): Promise<GroupTurnLockResult> {
  const ttlMs = opts?.ttlMs ?? GROUP_TURN_LOCK_TTL_MS;
  const token = randomUUID();
  const until = new Date(Date.now() + ttlMs).toISOString();

  // Upsert the context row so the CAS update has a target. ON CONFLICT keeps
  // existing collected_facts (quiet mode, setup state, etc.) intact.
  await prisma.$executeRaw(Prisma.sql`
    INSERT INTO comms.conversation_contexts (
      id,
      conversation_id,
      collected_facts,
      pending_asks,
      updated_at
    )
    VALUES (
      gen_random_uuid(),
      ${conversationId}::uuid,
      '{}'::jsonb,
      ARRAY[]::text[],
      NOW()
    )
    ON CONFLICT (conversation_id) DO NOTHING
  `);

  // Single UPDATE: write the lock only when until is missing or in the past.
  const updated = await prisma.$executeRaw(Prisma.sql`
    UPDATE comms.conversation_contexts
    SET
      collected_facts = jsonb_set(
        COALESCE(collected_facts, '{}'::jsonb),
        '{__group_turn_lock}',
        jsonb_build_object('token', ${token}::text, 'until', ${until}::text)
      ),
      updated_at = NOW()
    WHERE conversation_id = ${conversationId}::uuid
      AND (
        collected_facts->'__group_turn_lock'->>'until' IS NULL
        OR (collected_facts->'__group_turn_lock'->>'until')::timestamptz < NOW()
      )
  `);

  if (Number(updated) > 0) {
    return { acquired: true, token };
  }
  return { acquired: false };
}

/** Clear the lock only when `token` matches the holder. Wrong token is a no-op. */
export async function releaseGroupTurnLock(
  conversationId: string,
  token: string,
): Promise<void> {
  await prisma.$executeRaw(Prisma.sql`
    UPDATE comms.conversation_contexts
    SET
      collected_facts = COALESCE(collected_facts, '{}'::jsonb) - '__group_turn_lock',
      updated_at = NOW()
    WHERE conversation_id = ${conversationId}::uuid
      AND collected_facts->'__group_turn_lock'->>'token' = ${token}
  `);
}

/**
 * Inbound rows persisted after `since` (strict). Used by the lock holder to
 * fold in messages that arrived while it was generating.
 */
export async function findUnansweredGroupInboundsSince(
  conversationId: string,
  sinceIso: string,
): Promise<UnansweredGroupInbound[]> {
  const rows = await prisma.message.findMany({
    where: {
      conversationId,
      direction: "inbound",
      createdAt: { gt: new Date(sinceIso) },
    },
    select: {
      id: true,
      blooioMessageSid: true,
      body: true,
      createdAt: true,
      authorActorId: true,
    },
    orderBy: { createdAt: "asc" },
  });

  return rows.map((row) => ({
    id: row.id,
    blooioMessageSid: row.blooioMessageSid,
    body: row.body ?? "",
    createdAt: row.createdAt,
    authorActorId: row.authorActorId ?? null,
  }));
}
