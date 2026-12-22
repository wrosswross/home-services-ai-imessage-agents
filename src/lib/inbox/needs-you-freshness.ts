// Loads a tenant's actionable Needs You tasks with what the staleness rule
// needs (task-freshness.ts). Every count and list goes through here.

import type { InboxTaskKind, InboxTaskStatus, Prisma } from "@prisma/client";

import {
  classifyTaskFreshness,
  currentVisitStartedAt,
  isTestTaskMetadata,
  latestRequestedTime,
  type StaleReason,
} from "@/lib/inbox/task-freshness";
import { ACTIONABLE_INBOX_TASK_STATUSES } from "@/lib/inbox/task-lifecycle";
import { prisma } from "@/lib/prisma";

// Open items per tenant are few; this only guards a runaway tenant.
const SCAN_LIMIT = 200;

export type ClassifiedNeedsYouTask = {
  id: string;
  kind: InboxTaskKind;
  status: InboxTaskStatus;
  title: string;
  preview: string;
  referencedConversationId: string;
  subjectActorId: string | null;
  metadata: Prisma.JsonValue;
  createdAt: Date;
  stale: boolean;
  staleReason: StaleReason | null;
  isTest: boolean;
  /** The customer's requested time (ISO), when they picked one. */
  requestedStartIso: string | null;
};

/** Counts for the owner: fresh and not a test lead. */
export function countsForOwner(task: { stale: boolean; isTest: boolean }): boolean {
  return !task.stale && !task.isTest;
}

/** Newest first, like the Needs You list. */
export async function loadClassifiedNeedsYouTasks(
  tenantId: string,
  now: Date = new Date(),
): Promise<ClassifiedNeedsYouTask[]> {
  const tasks = await prisma.inboxTask.findMany({
    where: { tenantId, status: { in: [...ACTIONABLE_INBOX_TASK_STATUSES] } },
    orderBy: { createdAt: "desc" },
    take: SCAN_LIMIT,
    select: {
      id: true,
      kind: true,
      status: true,
      title: true,
      preview: true,
      referencedConversationId: true,
      subjectActorId: true,
      metadata: true,
      createdAt: true,
      events: { select: { kind: true, createdAt: true, metadata: true } },
    },
  });

  return tasks.map(({ events, ...task }) => {
    const freshness = classifyTaskFreshness(task, events, now);
    const requested = latestRequestedTime(
      task.metadata,
      events,
      currentVisitStartedAt(task.createdAt, events),
    );
    return {
      ...task,
      stale: freshness.stale,
      staleReason: freshness.reason,
      isTest: isTestTaskMetadata(task.metadata),
      requestedStartIso: requested ? requested.toISOString() : null,
    };
  });
}

/** The count every surface shows: fresh, non-test, actionable items. */
export async function countFreshNeedsYouTasks(
  tenantId: string,
  now: Date = new Date(),
): Promise<number> {
  const tasks = await loadClassifiedNeedsYouTasks(tenantId, now);
  return tasks.filter(countsForOwner).length;
}
