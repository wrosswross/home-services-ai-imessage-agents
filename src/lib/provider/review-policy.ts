// Review-request policy stored under channelPolicy.reviews.

export type ReviewDestination = "village" | "external";

export type ReviewPlace = "village" | "google" | "yelp" | "other";

export type ReviewPolicy = {
  /** Where customers are sent. Defaults to the Village review page. */
  destination?: ReviewDestination;
  /** Required when destination is "external" (Google/Yelp/etc.). */
  reviewUrl?: string;
  /**
   * Legacy mirror of the one review-requests setting
   * (customerCommunication.reviewRequests). Default on; false turns it off.
   */
  enabled?: boolean;
  /** Default for the invoice "Also request a review" checkbox. */
  autoSendAfterJob?: boolean;
  delayMinutes?: number;
  /** Payment is the only live send-time anchor. after_job is leftover storage. */
  delayAnchor?: "after_paid" | "after_job";
  channelPreference?: "auto" | "email" | "sms";
};

export const DEFAULT_REVIEW_DELAY_MINUTES = 15;
/** Retired job-complete default. Live send-time treated this as 15 unless already after_paid. */
export const RETIRED_JOB_COMPLETE_DELAY_MINUTES = 120;

export function readReviewPolicy(channelPolicy: unknown): ReviewPolicy {
  const policy = (channelPolicy as Record<string, unknown> | null)?.reviews;
  if (!policy || typeof policy !== "object" || Array.isArray(policy)) {
    return {};
  }
  return policy as ReviewPolicy;
}

export function resolveReviewDestination(policy: ReviewPolicy): ReviewDestination {
  return policy.destination === "external" ? "external" : "village";
}

/** Default the invoice checkbox on unless the provider turned it off. */
export function resolveReviewAskDefault(policy: ReviewPolicy): boolean {
  return policy.autoSendAfterJob !== false;
}

/**
 * Minutes to wait after payment (or Finish with no invoice).
 * Stored delayMinutes is honoured as written. Missing or invalid uses 15.
 */
export function resolveReviewDelayMinutes(policy: ReviewPolicy): number {
  const raw = policy.delayMinutes;
  if (typeof raw !== "number" || !Number.isFinite(raw) || raw < 0) {
    return DEFAULT_REVIEW_DELAY_MINUTES;
  }
  return Math.round(raw);
}

/**
 * One-time repair for rows stored under the retired job-complete trigger.
 * 120 without after_paid used to send at 15 minutes. Persist that delay
 * and stamp the payment anchor so the resolver can stop rewriting.
 */
export function normalizeLegacyReviewPolicy(policy: ReviewPolicy): ReviewPolicy {
  const next: ReviewPolicy = { ...policy };
  if (
    next.delayMinutes === RETIRED_JOB_COMPLETE_DELAY_MINUTES &&
    next.delayAnchor !== "after_paid"
  ) {
    next.delayMinutes = DEFAULT_REVIEW_DELAY_MINUTES;
  }
  if (next.delayAnchor !== "after_paid") {
    next.delayAnchor = "after_paid";
  }
  return next;
}

/** An external review link we can put in a text: a parseable http(s) URL. */
export function isUsableReviewUrl(url: string | null | undefined): boolean {
  const trimmed = url?.trim();
  if (!trimmed) return false;
  try {
    const parsed = new URL(trimmed);
    return (
      (parsed.protocol === "https:" || parsed.protocol === "http:") &&
      parsed.hostname.includes(".")
    );
  } catch {
    return false;
  }
}

export function reviewPlaceFromUrl(url: string | null | undefined): ReviewPlace {
  if (!url) return "other";
  try {
    const host = new URL(url).hostname.toLowerCase();
    if (
      host === "g.page" ||
      host.endsWith(".g.page") ||
      host.includes("google.") ||
      host.includes("goo.gl")
    ) {
      return "google";
    }
    if (host.includes("yelp.")) return "yelp";
  } catch {
    // pasted text that is not a URL
  }
  return "other";
}

export function reviewRequestCaption(opts: {
  serviceName?: string | null;
  destination: ReviewDestination;
  reviewUrl?: string | null;
}): string {
  const thanks = "Thanks again for having us.";
  if (opts.destination === "village") {
    const service = opts.serviceName?.trim();
    return service ? `${thanks} How was the ${service}?` : `${thanks} How did we do?`;
  }
  const place = reviewPlaceFromUrl(opts.reviewUrl);
  if (place === "google") return `${thanks} A Google review would mean a lot.`;
  if (place === "yelp") return `${thanks} A Yelp review would mean a lot.`;
  return `${thanks} If you have a minute, we would love a review.`;
}

export function reviewRequestMessage(opts: {
  serviceName?: string | null;
  destination: ReviewDestination;
  reviewUrl: string;
}): string {
  const url = opts.reviewUrl.trim();
  return `${reviewRequestCaption({ ...opts, reviewUrl: url })}\n\n${url}`;
}

/** @deprecated Use reviewRequestMessage({ destination: "village", reviewUrl }) */
export function villageReviewRequestMessage(serviceName?: string | null): string {
  return reviewRequestCaption({ destination: "village", serviceName });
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

export function generateReviewToken(): string {
  const chars = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
  let token = "";
  for (let i = 0; i < 32; i++) {
    token += chars.charAt(Math.floor(Math.random() * chars.length));
  }
  return token;
}

export const REVIEW_ACK_MESSAGE = "Thank you!";
export const REVIEW_BOUNCE_MESSAGE = "Tap the link to leave your review.";
