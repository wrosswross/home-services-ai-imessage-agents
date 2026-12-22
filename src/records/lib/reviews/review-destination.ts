import { Prisma } from "@/records/db/client";
import { prisma } from "@/records/lib/prisma";
import {
  reviewRequestCaption,
  reviewRequestMessage,
  type ReviewDestination,
} from "@/records/lib/messaging/copy";

export type { ReviewDestination };
export { reviewRequestCaption, reviewRequestMessage };

export type ProviderReviewSettings = {
  /** The one review-requests setting. Default on. */
  enabled: boolean;
  destination: ReviewDestination;
  reviewUrl: string | null;
  /** Stored checkbox default ("Ask by default"). Default on. */
  autoSendAfterJob: boolean;
  /**
   * What the per-job "Also request a review" checkbox starts as: on only
   * when review requests are on and the provider asks by default.
   */
  askByDefault: boolean;
  delayMinutes: number;
};

type ReviewPolicyJson = {
  enabled?: boolean;
  destination?: string;
  reviewUrl?: string;
  autoSendAfterJob?: boolean;
  delayMinutes?: number;
  delayAnchor?: string;
};

export const DEFAULT_REVIEW_DELAY_MINUTES = 15;

/**
 * Minutes to wait after payment (or Finish with no invoice).
 * Stored delayMinutes is honoured as written. Missing or invalid uses 15.
 * Must match resolveReviewDelayMinutes in the messaging side: both read the same
 * comms.provider_preferences row, so a second opinion here is a split brain.
 */
export function resolveReviewDelayMinutes(policy: ReviewPolicyJson): number {
  const raw = policy.delayMinutes;
  if (typeof raw !== "number" || !Number.isFinite(raw) || raw < 0) {
    return DEFAULT_REVIEW_DELAY_MINUTES;
  }
  return Math.round(raw);
}

export function resolveReviewAskDefault(policy: { autoSendAfterJob?: boolean }): boolean {
  return policy.autoSendAfterJob !== false;
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

/**
 * Same rule as the messaging side isReviewRequestsEnabled: default on, and an
 * explicit false on either stored key (customerCommunication.reviewRequests
 * or the legacy reviews.enabled) turns it off.
 */
export function isReviewRequestsEnabled(channelPolicy: unknown): boolean {
  const policy = asRecord(channelPolicy);
  const cc = asRecord(policy.customerCommunication);
  const reviews = asRecord(policy.reviews);
  return cc.reviewRequests !== false && reviews.enabled !== false;
}

/** Pure read of comms.provider_preferences.channel_policy review settings. */
export function resolveProviderReviewSettings(channelPolicy: unknown): ProviderReviewSettings {
  const reviews = asRecord(asRecord(channelPolicy).reviews) as ReviewPolicyJson;
  const destination: ReviewDestination =
    reviews.destination === "external" ? "external" : "village";
  const enabled = isReviewRequestsEnabled(channelPolicy);
  const autoSendAfterJob = resolveReviewAskDefault(reviews);

  return {
    enabled,
    destination,
    reviewUrl:
      typeof reviews.reviewUrl === "string" && reviews.reviewUrl.trim().length > 0
        ? reviews.reviewUrl.trim()
        : null,
    autoSendAfterJob,
    askByDefault: enabled && autoSendAfterJob,
    delayMinutes: resolveReviewDelayMinutes(reviews),
  };
}

/**
 * Read review prefs from comms.provider_preferences
 * (shared DB; Village does not own this table in Prisma).
 */
export async function loadProviderReviewSettings(
  providerProfileId: string,
): Promise<ProviderReviewSettings> {
  const rows = await prisma.$queryRaw<Array<{ channel_policy: unknown }>>(
    Prisma.sql`
      SELECT channel_policy
      FROM comms.provider_preferences
      WHERE tenant_id = ${providerProfileId}::uuid
      LIMIT 1
    `,
  );
  return resolveProviderReviewSettings(rows[0]?.channel_policy ?? {});
}

export function externalReviewRequestMessage(opts: {
  serviceName?: string | null;
  reviewUrl: string;
  businessName?: string | null;
}): string {
  return reviewRequestMessage({
    destination: "external",
    serviceName: opts.serviceName,
    reviewUrl: opts.reviewUrl,
  });
}
