// Village stopped plans at the renewal deadline with
// no yes (Feb 15 for a March season): no answer, a customer's no the owner
// didn't act on, or a plan the owner left out. Each stop goes
// into the customer's conversation history so Vinny knows on any channel,
// and the renewal's open Needs You items (a "Said no" waiting on the owner)
// close: there's nothing left to decide. An item holding an offer that never
// saved becomes a new item for the owner instead.
// Not built yet: the owner's Feb 15 summary text (who stopped).

import { inngest } from "@/inngest/client";
import { recordRenewalEvent } from "@/lib/renewals/renewal-events";
import { closeRenewalNeedsYouAtDeadline } from "@/lib/renewals/renewal-needs-you";
import { findRenewalForTenant, type RenewalRow } from "@/lib/renewals/renewal-rows";

export type RenewalStopWhy = "no_answer" | "said_no" | "held_back";

export type RenewalsStoppedEventData = {
  providerProfileId: string;
  renewalIds: string[];
  /** Why each stopped. Older Village builds send only renewalIds (no answer). */
  stops?: Array<{ renewalId: string; why: RenewalStopWhy }>;
};

export function stoppedSummary(row: Pick<RenewalRow, "customerName" | "planName">, why: RenewalStopWhy): string {
  const plan = `${row.customerName}'s ${row.planName}`;
  switch (why) {
    case "said_no":
      return `${plan} ended at the renewal deadline: they said no and it wasn't settled`;
    case "held_back":
      return `${plan} ended at the renewal deadline: it was left out of the renewal texts`;
    default:
      return `${plan} ended at the renewal deadline: no answer`;
  }
}

export const planRenewalsStopped = inngest.createFunction(
  { id: "plan-renewals-stopped", retries: 2 },
  { event: "comms/renewals.stopped" },
  async ({ event, step }) => {
    const data = event.data as RenewalsStoppedEventData;
    if (!data?.providerProfileId || !Array.isArray(data.renewalIds)) return { skipped: "missing_required_fields" };
    const whyById = new Map((data.stops ?? []).map((s) => [s.renewalId, s.why]));
    let recorded = 0;
    for (const renewalId of data.renewalIds) {
      const done = await step.run(`stopped-${renewalId}`, async () => {
        const row = await findRenewalForTenant(data.providerProfileId, renewalId);
        if (!row) return false;
        await closeRenewalNeedsYouAtDeadline(row);
        await recordRenewalEvent({
          tenantId: row.providerProfileId,
          renewalId: row.id,
          moment: "stopped",
          summary: stoppedSummary(row, whyById.get(renewalId) ?? "no_answer"),
          customerPhone: row.customerPhone,
        });
        return true;
      });
      if (done) recorded += 1;
    }
    return { recorded };
  },
);
