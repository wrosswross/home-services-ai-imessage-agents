// Shared tenant-scoped inbox task identity. Reopen and create must use the
// same conversation+kind match so we do not open a duplicate row.

import type { InboxTaskKind, InboxTaskStatus, Prisma } from "@prisma/client";

import { prisma } from "@/lib/prisma";

export type MatchingInboxTask = {
  id: string;
  kind: InboxTaskKind;
  status: InboxTaskStatus;
  subjectActorId: string | null;
  metadata: Prisma.JsonValue;
};

export type FindMatchingInboxTaskInput = {
  tenantId: string;
  referencedConversationId: string;
  kind?: InboxTaskKind | InboxTaskKind[];
  subjectActorId?: string | null;
  statuses: InboxTaskStatus[];
};

export function pickPreferredInboxTask<
  T extends { subjectActorId: string | null; createdAt?: Date },
>(tasks: T[], subjectActorId?: string | null): T | null {
  if (tasks.length === 0) return null;

  const exact =
    subjectActorId != null
      ? tasks.filter((task) => task.subjectActorId === subjectActorId)
      : [];
  const unscoped = tasks.filter((task) => task.subjectActorId == null);
  const pool = exact.length > 0 ? exact : unscoped.length > 0 ? unscoped : tasks;

  return (
    [...pool].sort((a, b) => {
      const aTime = a.createdAt?.getTime() ?? 0;
      const bTime = b.createdAt?.getTime() ?? 0;
      return bTime - aTime;
    })[0] ?? null
  );
}

/** Latest matching task for this tenant conversation (and kind, when given). */
export async function findMatchingInboxTask(
  input: FindMatchingInboxTaskInput,
): Promise<MatchingInboxTask | null> {
  if (input.statuses.length === 0) return null;

  const tasks = await prisma.inboxTask.findMany({
    where: {
      tenantId: input.tenantId,
      referencedConversationId: input.referencedConversationId,
      status: { in: input.statuses },
      ...(input.kind
        ? { kind: Array.isArray(input.kind) ? { in: input.kind } : input.kind }
        : {}),
    },
    orderBy: { createdAt: "desc" },
    select: {
      id: true,
      kind: true,
      status: true,
      subjectActorId: true,
      metadata: true,
      createdAt: true,
    },
  });

  const picked = pickPreferredInboxTask(tasks, input.subjectActorId);
  if (!picked) return null;
  return {
    id: picked.id,
    kind: picked.kind,
    status: picked.status,
    subjectActorId: picked.subjectActorId,
    metadata: picked.metadata,
  };
}
