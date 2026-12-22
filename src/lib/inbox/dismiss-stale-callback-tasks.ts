// Auto-dismiss ignored storefront callback_requested tasks that have sat
// open with no provider action. confirm_send drafts stay for a human.

import { logger } from "@/lib/logger";
import { prisma } from "@/lib/prisma";
import { resolveInboxTask } from "@/lib/inbox/create-inbox-task";

export const STALE_CALLBACK_DISMISS_DAYS = 14;

export async function dismissStaleIgnoredCallbackTasks(
  tenantId: string,
  now: Date = new Date(),
): Promise<number> {
  const cutoff = new Date(
    now.getTime() - STALE_CALLBACK_DISMISS_DAYS * 24 * 60 * 60 * 1000,
  );

  // Ignored storefront callbacks stay dismissable only while still `open`.
  // processing / awaiting_outcome mean work already started or a send happened.
  const tasks = await prisma.inboxTask.findMany({
    where: {
      tenantId,
      status: "open",
      kind: "callback_requested",
      createdAt: { lt: cutoff },
    },
    select: {
      id: true,
      events: { select: { kind: true } },
    },
  });

  let dismissed = 0;
  for (const task of tasks) {
    const hasHumanEvent = task.events.some((event) => event.kind !== "sweeper_nudge");
    if (hasHumanEvent) continue;

    const result = await resolveInboxTask({
      tenantId,
      taskId: task.id,
      action: "dismiss",
    });
    if (result.ok) {
      dismissed += 1;
    } else {
      logger.warn("stale_callback_dismiss.failed", {
        tenantId,
        taskId: task.id,
        reason: result.reason,
      });
    }
  }

  if (dismissed > 0) {
    logger.info("stale_callback_dismiss.complete", { tenantId, dismissed });
  }

  return dismissed;
}
