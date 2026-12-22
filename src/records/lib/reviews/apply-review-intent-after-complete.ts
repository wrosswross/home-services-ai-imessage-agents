import { signedCommsFetch } from "@/records/lib/comms/server";
import type { EnsureDraftInvoiceResult } from "@/records/lib/invoices/ensure-draft-invoice-for-completed-booking";
import { persistRequestReviewOnPaid } from "@/records/lib/reviews/persist-request-review-on-paid";
import { loadProviderReviewSettings } from "@/records/lib/reviews/review-destination";
import { captureException } from "@/records/lib/server/observability";
import { providerCanRequestReviews } from "@/records/lib/reviews/review-plan";

export function invoiceIdFromEnsureResult(result: EnsureDraftInvoiceResult): string | null {
  if (result.status === "created" || result.status === "idempotent") {
    return result.invoiceId;
  }
  if (result.status === "agreement") {
    if (result.result.status === "created") return result.result.invoiceId;
    if (result.result.status === "idempotent") return result.result.invoiceId ?? null;
  }
  return null;
}

/**
 * After Finish: persist the checkbox on an invoice, or enqueue the delayed
 * review SMS when this job will not produce one.
 */
export async function applyReviewIntentAfterComplete(input: {
  bookingId: string;
  providerProfileId: string;
  requestReview?: boolean;
  invoiceResult: EnsureDraftInvoiceResult;
}): Promise<void> {
  const invoiceId = invoiceIdFromEnsureResult(input.invoiceResult);
  if (invoiceId) {
    if (typeof input.requestReview === "boolean") {
      await persistRequestReviewOnPaid(invoiceId, input.requestReview);
    }
    return;
  }

  const shouldAsk =
    typeof input.requestReview === "boolean"
      ? input.requestReview
      : (await loadProviderReviewSettings(input.providerProfileId)).askByDefault;
  if (!shouldAsk) return;
  if (!(await providerCanRequestReviews(input.providerProfileId))) return;

  try {
    await signedCommsFetch(input.providerProfileId, "/api/inbox/review-request", {
      method: "POST",
      body: JSON.stringify({ bookingId: input.bookingId }),
    });
  } catch (err) {
    captureException(err, {
      context: "enqueue-review-request",
      bookingId: input.bookingId,
    });
  }
}
