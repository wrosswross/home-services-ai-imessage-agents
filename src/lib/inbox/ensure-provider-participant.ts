import { Prisma } from "@prisma/client";

import { findTenantProviderActor } from "@/lib/identity/tenant-provider-actor";
import { prismaDirect } from "@/lib/prisma";

export type EnsureProviderParticipantResult = {
  lastReadAt: Date;
  created: boolean;
  repaired: boolean;
};

export type ProviderParticipantRow = {
  id: string;
  actorId: string;
  removedAt: Date | null;
  addedAt: Date;
};

export {
  chooseTenantProviderActor,
  findTenantProviderActor,
} from "@/lib/identity/tenant-provider-actor";
export type { TenantProviderActor } from "@/lib/identity/tenant-provider-actor";

/**
 * Prefer an active row, then the canonical tenant provider actor, then the
 * newest addedAt. Postgres NULLS LAST would otherwise let a removed row beat
 * an active one.
 */
export function chooseProviderParticipantForRead(
  rows: readonly ProviderParticipantRow[],
  ownerActorId: string | null,
): ProviderParticipantRow | null {
  if (rows.length === 0) return null;
  return [...rows].sort((a, b) => {
    const aActive = a.removedAt == null ? 0 : 1;
    const bActive = b.removedAt == null ? 0 : 1;
    if (aActive !== bActive) return aActive - bActive;

    if (ownerActorId) {
      const aOwner = a.actorId === ownerActorId ? 0 : 1;
      const bOwner = b.actorId === ownerActorId ? 0 : 1;
      if (aOwner !== bOwner) return aOwner - bOwner;
    }

    const added = b.addedAt.getTime() - a.addedAt.getTime();
    if (added !== 0) return added;
    return a.id.localeCompare(b.id);
  })[0] ?? null;
}

async function lockTenantConversation(
  tx: Prisma.TransactionClient,
  conversationId: string,
  tenantId: string,
): Promise<boolean> {
  const rows = await tx.$queryRaw<Array<{ id: string }>>`
    SELECT id
    FROM comms.conversations
    WHERE id = ${conversationId}::uuid
      AND tenant_id = ${tenantId}::uuid
    FOR UPDATE
  `;
  return rows.length > 0;
}

async function stampProviderParticipant(
  tx: Prisma.TransactionClient,
  opts: {
    conversationId: string;
    lastReadAt: Date;
    ownerActorId: string | null;
    ownerPhoneE164: string | null;
  },
): Promise<EnsureProviderParticipantResult> {
  const rows = await tx.conversationParticipant.findMany({
    where: {
      conversationId: opts.conversationId,
      role: "provider",
    },
    select: { id: true, actorId: true, removedAt: true, addedAt: true },
  });

  const existing = chooseProviderParticipantForRead(rows, opts.ownerActorId);
  if (existing) {
    const repaired = existing.removedAt != null;
    await tx.conversationParticipant.update({
      where: { id: existing.id },
      data: { lastReadAt: opts.lastReadAt, removedAt: null },
    });
    return { lastReadAt: opts.lastReadAt, created: false, repaired };
  }

  if (!opts.ownerActorId) {
    return { lastReadAt: opts.lastReadAt, created: false, repaired: false };
  }

  await tx.conversationParticipant.create({
    data: {
      conversationId: opts.conversationId,
      actorId: opts.ownerActorId,
      role: "provider",
      phoneE164: opts.ownerPhoneE164,
      lastReadAt: opts.lastReadAt,
    },
  });
  return { lastReadAt: opts.lastReadAt, created: true, repaired: false };
}

/**
 * Persist lastReadAt on the provider participant. Creates a missing row or
 * un-removes a soft-deleted one so mark-read can stick on older threads.
 *
 * Concurrent mark-reads serialize on the conversation row, then recheck
 * participants before insert. There is no unique index to lean on.
 */
export async function ensureProviderParticipantForRead(opts: {
  conversationId: string;
  tenantId: string;
  lastReadAt?: Date;
}): Promise<EnsureProviderParticipantResult> {
  const lastReadAt = opts.lastReadAt ?? new Date();
  const owner = await findTenantProviderActor(opts.tenantId);

  return prismaDirect.$transaction(async (tx) => {
    const locked = await lockTenantConversation(
      tx,
      opts.conversationId,
      opts.tenantId,
    );
    if (!locked) {
      return { lastReadAt, created: false, repaired: false };
    }

    return stampProviderParticipant(tx, {
      conversationId: opts.conversationId,
      lastReadAt,
      ownerActorId: owner?.id ?? null,
      ownerPhoneE164: owner?.phoneE164 ?? null,
    });
  });
}
