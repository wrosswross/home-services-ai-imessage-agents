// Shared delayed review send. Invoice-paid and Finish-with-no-invoice
// both enqueue comms/review.request so copy and cooldown stay one path.

import { inngest } from "@/inngest/client";
import { prisma } from "@/lib/prisma";
import { logger } from "@/lib/logger";
import { sendReviewRequest } from "@/lib/provider/send-review-request";
import {
  readReviewPolicy,
  resolveReviewDelayMinutes,
} from "@/lib/provider/review-policy";

export type ReviewRequestEventData = {
  providerProfileId: string;
  bookingId?: string;
  invoiceId?: string;
};

export const deferredReviewRequest = inngest.createFunction(
  { id: "deferred-review-request", retries: 2 },
  { event: "comms/review.request" },
  async ({ event, step }) => {
    const data = event.data as ReviewRequestEventData;
    const tenantId = data.providerProfileId;

    const delayMinutes = await step.run("resolve-delay", async () => {
      const prefs = await prisma.providerPreferences.findUnique({
        where: { tenantId },
        select: { channelPolicy: true },
      });
      return resolveReviewDelayMinutes(readReviewPolicy(prefs?.channelPolicy));
    });

    if (delayMinutes > 0) {
      await step.sleep("wait-before-review", `${delayMinutes}m`);
    }

    const result = await step.run("send-review-request", async () => {
      return sendReviewRequest({
        tenantId,
        bookingId: data.bookingId,
        invoiceId: data.invoiceId,
      });
    });

    logger.info("deferred_review_request.result", {
      tenantId,
      bookingId: data.bookingId,
      invoiceId: data.invoiceId,
      ...result,
    });

    return result;
  },
);
