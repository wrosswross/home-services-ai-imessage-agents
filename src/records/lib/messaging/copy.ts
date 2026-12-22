export const REVIEW_ACK_MESSAGE = "Thank you!";

export const REVIEW_BOUNCE_MESSAGE = "Tap the link to leave your review.";

export type ReviewDestination = "village" | "external";

export type ReviewPlace = "village" | "google" | "yelp" | "other";

/** Infer Google / Yelp / other from the host the provider pasted. */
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

/** SMS / email caption only. The URL is sent in its own bubble (or on the next line). */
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

/** Caption plus URL for a single-body send (email, or SMS that comms will split). */
export function reviewRequestMessage(opts: {
  serviceName?: string | null;
  destination: ReviewDestination;
  reviewUrl: string;
}): string {
  const url = opts.reviewUrl.trim();
  return `${reviewRequestCaption({ ...opts, reviewUrl: url })}\n\n${url}`;
}

export const REVIEW_RATING_TIERS = [
  "Very poor experience",
  "Below expectations",
  "Okay, but could be improved",
  "Good experience",
  "Excellent experience",
] as const;
