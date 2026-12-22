// Retired: job-complete is no longer the review trigger.
// Invoice paid (or Finish with no invoice) enqueues comms/review.request.
// Keep this handler so in-flight comms/job.completed events no-op.

import { inngest } from "@/inngest/client";
import { logger } from "@/lib/logger";

export const autoReviewRequest = inngest.createFunction(
  { id: "auto-review-request", retries: 0 },
  { event: "comms/job.completed" },
  async ({ event }) => {
    const { bookingId, providerProfileId: tenantId } = event.data as {
      bookingId?: string;
      providerProfileId?: string;
    };
    logger.info("auto_review_request.skipped_retired_path", {
      tenantId,
      bookingId,
    });
    return { skipped: "job_complete_path_retired" };
  },
);
