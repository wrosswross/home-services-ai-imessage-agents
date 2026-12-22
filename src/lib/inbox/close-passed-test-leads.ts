// Test leads whose requested time passed close themselves. Only tasks stored with metadata.isTest: true, which new leads
// get when they are written. Older test items are closed only once the founder
// approves the backfill. Sends no texts.

import { resolveInboxTask } from "@/lib/inbox/create-inbox-task";
import { loadClassifiedNeedsYouTasks } from "@/lib/inbox/needs-you-freshness";
import { recordTaskEvent } from "@/lib/inbox/task-events";
import { logger } from "@/lib/logger";

export const PASSED_TEST_LEAD_CLOSE_BODY =
  "Closed automatically: this was a test lead and the requested time passed.";

export async function closePassedTestLeadTasks(
  tenantId: string,
  now: Date = new Date(),
): Promise<number> {
  const tasks = await loadClassifiedNeedsYouTasks(tenantId, now);
  const due = tasks.filter(
    (task) =>
      task.status === "open" &&
      task.isTest &&
      task.staleReason === "requested_time_passed",
  );

  let closed = 0;
  for (const task of due) {
    const result = await resolveInboxTask({ tenantId, taskId: task.id, action: "dismiss" });
    if (!result.ok) {
      logger.warn("close_passed_test_lead.failed", { tenantId, taskId: task.id, reason: result.reason });
      continue;
    }
    closed += 1;
    await recordTaskEvent({
      tenantId,
      taskId: task.id,
      kind: "external_outcome",
      body: PASSED_TEST_LEAD_CLOSE_BODY,
      metadata: { source: "close_passed_test_lead", reason: "requested_time_passed" },
    });
  }

  if (closed > 0) {
    logger.info("close_passed_test_lead.complete", { tenantId, closed });
  }
  return closed;
}
