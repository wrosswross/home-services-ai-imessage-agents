// Reports a customer's texts to Village's lead record.
// Queued by src/lib/leads/lead-activity.ts from the inbound turn and the
// customer dispatch path.

import { inngest } from "@/inngest/client";
import { logger } from "@/lib/logger";
import { prisma } from "@/lib/prisma";
import { LEAD_ACTIVITY_EVENT, type LeadActivityEventData } from "@/lib/leads/lead-activity";
import { recordLeadText, type LeadTextResult } from "@/lib/village/leads-client";

type ActivityOutcome = LeadTextResult | { skipped: string };

/** Send a customer's texts to Village, in order. Exported for tests. */
export async function recordLeadActivity(data: LeadActivityEventData): Promise<ActivityOutcome[]> {
  let phone = data.phoneE164 ?? null;
  let name: string | null = null;
  if (data.customerActorId) {
    const actor = await prisma.actor.findUnique({
      where: { id: data.customerActorId },
      select: { phoneE164: true, firstName: true, lastName: true, kind: true },
    });
    // Only customers have leads; an owner or crew member in a group does not.
    if (actor && actor.kind !== "homeowner") return [{ skipped: "not_a_customer" }];
    phone ??= actor?.phoneE164 ?? null;
    name = [actor?.firstName, actor?.lastName].filter(Boolean).join(" ") || null;
  }
  if (!phone) return [{ skipped: "no_phone" }];

  const out: ActivityOutcome[] = [];
  for (const item of data.items) {
    const res = await recordLeadText(
      data.tenantId,
      {
        phone,
        direction: item.direction,
        // Untagged outbound texts are the owner's (quotes, reminders, relays).
        ...(item.direction === "outbound" ? { by: item.by ?? "owner" } : {}),
        name,
        text: item.text ?? null,
        at: item.at,
      },
      `lead-activity:${item.key}`,
    );
    if (!res.ok) {
      // A 5xx or unreachable Village is retried by Inngest (earlier items
      // replay from Village's idempotency store); a 4xx never will succeed.
      if (res.status >= 500) throw new Error(`village leads/text ${res.status} ${res.code}`);
      logger.warn("lead_activity.rejected", { tenantId: data.tenantId, status: res.status, code: res.code });
      out.push({ skipped: res.code });
      continue;
    }
    out.push(res.result);
  }
  return out;
}

export const recordLeadActivityFn = inngest.createFunction(
  { id: "record-lead-activity", retries: 3 },
  { event: LEAD_ACTIVITY_EVENT },
  async ({ event, step }) =>
    step.run("record", async () => recordLeadActivity(event.data as LeadActivityEventData)),
);
