/**
 * Eval ATL Shine needs reviews opted in so send_review_request stays composed.
 * Live testers still opt in via Settings; this is harness-only.
 */

export function withFullLoopReviewsEnabled(
  channelPolicy: unknown,
): Record<string, unknown> {
  const existing =
    channelPolicy && typeof channelPolicy === "object" && !Array.isArray(channelPolicy)
      ? (channelPolicy as Record<string, unknown>)
      : {};
  const existingReviews =
    existing.reviews && typeof existing.reviews === "object" && !Array.isArray(existing.reviews)
      ? (existing.reviews as Record<string, unknown>)
      : {};
  const existingComms =
    existing.customerCommunication &&
    typeof existing.customerCommunication === "object" &&
    !Array.isArray(existing.customerCommunication)
      ? (existing.customerCommunication as Record<string, unknown>)
      : {};

  return {
    ...existing,
    reviews: {
      ...existingReviews,
      enabled: true,
      destination: existingReviews.destination ?? "village",
    },
    customerCommunication: {
      ...existingComms,
      reviewRequests: true,
    },
  };
}
