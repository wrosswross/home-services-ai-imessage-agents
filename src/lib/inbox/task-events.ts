// Durable per-task activity timeline plus mirroring into the shared
// ConversationEvent spine so agents on the customer thread see delegations.

import type { InboxTaskEventKind } from "@prisma/client";

import { logger } from "@/lib/logger";
import { prisma } from "@/lib/prisma";

export type RecordTaskEventInput = {
  tenantId: string;
  taskId: string;
  kind: InboxTaskEventKind;
  body: string;
  delegateId?: string | null;
  metadata?: Record<string, unknown>;
};

/** Append an event to a task's timeline. Fail-soft: never throws. */
export async function recordTaskEvent(input: RecordTaskEventInput): Promise<boolean> {
  try {
    const task = await prisma.inboxTask.findFirst({
      where: { id: input.taskId, tenantId: input.tenantId },
      select: { id: true },
    });
    if (!task) {
      logger.warn("task_event.task_not_found", {
        tenantId: input.tenantId,
        taskId: input.taskId,
        kind: input.kind,
      });
      return false;
    }

    await prisma.inboxTaskEvent.create({
      data: {
        tenantId: input.tenantId,
        taskId: input.taskId,
        kind: input.kind,
        body: input.body,
        delegateId: input.delegateId ?? null,
        metadata: (input.metadata ?? {}) as never,
      },
    });
    return true;
  } catch (err) {
    logger.warn("task_event.write_failed", {
      tenantId: input.tenantId,
      taskId: input.taskId,
      error: err instanceof Error ? err.message : String(err),
    });
    return false;
  }
}

export type MirrorDelegateEventInput = {
  tenantId: string;
  conversationId: string;
  customerActorId?: string | null;
  summary: string;
  delegateId: string;
  taskId?: string | null;
};

/** Mirror a delegation step into ConversationEvent so agents see it as history. Fail-soft. */
export async function mirrorDelegateConversationEvent(
  input: MirrorDelegateEventInput,
): Promise<void> {
  try {
    await prisma.conversationEvent.create({
      data: {
        tenantId: input.tenantId,
        conversationId: input.conversationId,
        customerActorId: input.customerActorId ?? null,
        kind: "dashboard_action",
        summary: input.summary,
        metadata: {
          delegateId: input.delegateId,
          taskId: input.taskId ?? null,
        },
      },
    });
  } catch (err) {
    logger.warn("task_event.mirror_failed", {
      tenantId: input.tenantId,
      conversationId: input.conversationId,
      error: err instanceof Error ? err.message : String(err),
    });
  }
}

/** Clip long bodies for event summaries. */
export function clipEventSummary(text: string, max = 300): string {
  const trimmed = text.trim();
  return trimmed.length <= max ? trimmed : `${trimmed.slice(0, max - 1)}…`;
}
