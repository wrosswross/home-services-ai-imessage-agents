// A review ask that was deferred (quiet hours, warmup) and then cancelled by
// the outbound queue (opt-out, messages paused, setting off, send failure)
// never reached the customer. Release its review_requests row so it does not
// block the job and the customer for 90 days, and tell the owner.

import { Prisma } from "@prisma/client";

import { logger } from "@/lib/logger";
import { prisma } from "@/lib/prisma";
import { parseEmailQueueMeta, parseSmsQueueMeta } from "@/lib/messaging/gate-customer-send";
import { releaseReviewAsk } from "@/lib/provider/review-request-cadence";
import {
  queueCancelCode,
  recordReviewRequestNotSent,
  reviewNotSentReason,
} from "@/lib/provider/review-request-notice";

export function reviewRequestIdFromQueueItem(item: {
  channel: string;
  bodyHtml: string | null;
}): string | null {
  if (item.channel === "sms") return parseSmsQueueMeta(item.bodyHtml)?.reviewRequestId ?? null;
  if (item.channel === "email") {
    return parseEmailQueueMeta(item.bodyHtml)?.meta.reviewRequestId ?? null;
  }
  return null;
}

export async function releaseQueuedReviewAsk(
  item: {
    id: string;
    tenantId: string;
    channel: string;
    bodyHtml: string | null;
    toName?: string | null;
  },
  cancelReason: string | undefined,
): Promise<void> {
  const reviewRequestId = reviewRequestIdFromQueueItem(item);
  if (!reviewRequestId) return;
  try {
    const rows = await prisma.$queryRaw<
      Array<{ booking_id: string | null; conversation_id: string }>
    >(Prisma.sql`
      SELECT booking_id, conversation_id
      FROM public.review_requests
      WHERE id = ${reviewRequestId}::uuid
        AND provider_profile_id = ${item.tenantId}::uuid
      LIMIT 1
    `);
    const row = rows[0];
    await releaseReviewAsk({ tenantId: item.tenantId, reviewRequestId });
    if (!row) return;
    const code = queueCancelCode(cancelReason);
    await recordReviewRequestNotSent({
      tenantId: item.tenantId,
      bookingId: row.booking_id,
      invoiceId: row.conversation_id.startsWith("invoice:")
        ? row.conversation_id.slice("invoice:".length)
        : null,
      customerName: item.toName?.trim().split(" ")[0] ?? null,
      channel: item.channel === "email" ? "email" : "sms",
      code,
      reason: reviewNotSentReason(code, { detail: cancelReason?.replace(/_/g, " ") }),
    });
    logger.info("review_request.queued_ask_released", {
      tenantId: item.tenantId,
      queueItemId: item.id,
      reason: cancelReason,
    });
  } catch (err) {
    logger.warn("review_request.queued_ask_release_failed", {
      tenantId: item.tenantId,
      queueItemId: item.id,
      err: String(err),
    });
  }
}
