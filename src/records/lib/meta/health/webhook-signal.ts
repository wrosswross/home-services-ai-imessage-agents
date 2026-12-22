import "server-only";

import { prisma } from "@/records/lib/prisma";
import type { ProcessOutcome } from "@/records/lib/meta/process-lead-ad";

/** Graph codes on a refused lead read that say the connection itself is broken. */
const ACCESS_FAILURE = /code (190|10|2\d\d)\b/;

/** A refused lead fetch is an access problem, not a lead problem. */
export function leadFailureMeansBroken(outcome: ProcessOutcome): boolean {
  return outcome.status === "failed" && ACCESS_FAILURE.test(outcome.reason);
}

/**
 * After a webhook lead for a connected Page: notes the time (the drawer and
 * the check read lastWebhookAt and lastLeadAt), and when Meta refused the
 * lead for an access reason, runs the health check now instead of tomorrow
 *. The check pulls the
 * lead in once the connection is back. Best-effort: never throws.
 */
export async function noteConnectionWebhook(
  connectionId: string,
  outcome: ProcessOutcome,
  deps: { send?: (connectionId: string) => Promise<void>; now?: Date } = {},
): Promise<void> {
  const now = deps.now ?? new Date();
  try {
    await prisma.metaPageConnection.updateMany({
      where: { id: connectionId },
      data: {
        lastWebhookAt: now,
        ...(outcome.status === "delivered" || outcome.status === "no_phone"
          ? { lastLeadAt: now }
          : {}),
      },
    });
  } catch (err) {
    console.error("[meta-leadgen] could not note webhook time", { err: String(err).slice(0, 200) });
  }
  if (!leadFailureMeansBroken(outcome)) return;
  try {
    await (deps.send ?? sendCheckNow)(connectionId);
  } catch (err) {
    console.error("[meta-leadgen] health check not queued", { err: String(err).slice(0, 200) });
  }
}

async function sendCheckNow(connectionId: string): Promise<void> {
  const { inngest } = await import("@/records/inngest/client");
  // One check per connection per hour, however many leads fail in a burst.
  const hour = new Date().toISOString().slice(0, 13);
  await inngest.send({
    name: "village/meta-connection.check",
    id: `meta-check:${connectionId}:lead_failed:${hour}`,
    data: { connectionId, trigger: "lead_failed" },
  });
}
