// After a one-time job, Vinny asks if they'd like a
// plan (the owner's "Plan offers" setting). Rides on comms/job.completed,
// which Village and mark_job_status both emit. Waits a couple of hours so it
// doesn't land on top of the job-done text, the invoice and the receipt.

import { inngest } from "@/inngest/client";
import { logger } from "@/lib/logger";
import { sendPlanOfferAfterJob } from "@/lib/plan-offers/send-plan-offer";

export const PLAN_OFFER_DELAY = "2h";

export const planOfferAfterJob = inngest.createFunction(
  {
    id: "plan-offer-after-job",
    retries: 2,
    // One ask per job even when both emitters fire.
    idempotency: "event.data.bookingId",
  },
  { event: "comms/job.completed" },
  async ({ event, step }) => {
    const { bookingId, providerProfileId } = (event.data ?? {}) as {
      bookingId?: string;
      providerProfileId?: string;
    };
    if (!bookingId || !providerProfileId) return { skipped: "missing_required_fields" };
    await step.sleep("after-job", PLAN_OFFER_DELAY);
    const outcome = await step.run("plan-offer", () =>
      sendPlanOfferAfterJob({ providerProfileId, bookingId }),
    );
    logger.info("plan_offer.after_job", { tenantId: providerProfileId, bookingId, ...outcome });
    return outcome;
  },
);
