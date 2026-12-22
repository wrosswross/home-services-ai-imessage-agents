// The owner sent this season's renewal asks.
//
// Village emits `comms/renewals.started` with the new renewal rows. Asks that
// are already due go out now; an ask scheduled for later (not before the
// season running now has ended) and the one reminder go out from the
// sweep-open-loops run that finds them due. Both paths use the same sender,
// so a text is never sent twice.

import { inngest } from "@/inngest/client";
import { logger } from "@/lib/logger";
import { sendDueRenewalTexts } from "@/lib/renewals/send-renewal-texts";

export type RenewalsStartedEventData = {
  providerProfileId: string;
  seasonYear: number;
  renewalIds: string[];
};

export const planRenewalAsks = inngest.createFunction(
  { id: "plan-renewal-asks", retries: 2 },
  { event: "comms/renewals.started" },
  async ({ event, step }) => {
    const data = event.data as RenewalsStartedEventData;
    if (!data?.providerProfileId || !Array.isArray(data.renewalIds) || data.renewalIds.length === 0) {
      return { skipped: "missing_required_fields" };
    }
    const result = await sendDueRenewalTexts({
      // Only this business's rows, only the ones this event named.
      scope: { providerProfileId: data.providerProfileId, ids: data.renewalIds },
      includeReminders: false,
      step: { run: async (name, fn) => (await step.run(name, fn)) as never },
    });
    logger.info("plan_renewal.asks_started", {
      tenantId: data.providerProfileId,
      seasonYear: data.seasonYear,
      requested: data.renewalIds.length,
      ...result,
    });
    return result;
  },
);
