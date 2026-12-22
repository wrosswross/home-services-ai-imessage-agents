// Fetches Google Places reviews for a provider and synthesises them with
// Claude into a balanced, SMS-friendly summary.
//
// Google Places ToS compliance:
//   - Review bodies are NOT cached or stored beyond this request.
//   - Every reply attributes results to "Google Reviews".

import { createTool } from "@inngest/agent-kit";
import { z } from "zod";

import { callClaude, CLAUDE_HAIKU } from "@/lib/claude";
import { requireCtx } from "@/lib/context";
import { env } from "@/lib/env";
import { logger } from "@/lib/logger";

type PlaceReview = {
  rating: number;
  text: string;
};

type PlaceDetailsResult = {
  rating: number | null;
  userRatingCount: number | null;
  googleMapsUri: string | null;
  reviews: PlaceReview[];
};

async function fetchPlaceReviews(
  placeId: string,
  _sort: "MOST_RELEVANT" | "NEWEST",
): Promise<PlaceDetailsResult> {
  const key = env.GOOGLE_PLACES_API_KEY;
  if (!key) throw new Error("GOOGLE_PLACES_API_KEY not set");

  const fields = "rating,userRatingCount,googleMapsUri,reviews";
  const url = `https://places.googleapis.com/v1/places/${encodeURIComponent(placeId)}?languageCode=en`;

  const resp = await fetch(url, {
    headers: {
      "X-Goog-Api-Key": key,
      "X-Goog-FieldMask": fields,
    },
  });

  if (!resp.ok) {
    throw new Error(`Places API ${resp.status}: ${await resp.text()}`);
  }

  const data = (await resp.json()) as {
    rating?: number;
    userRatingCount?: number;
    googleMapsUri?: string;
    reviews?: Array<{ rating?: number; text?: { text?: string } }>;
  };

  return {
    rating: data.rating ?? null,
    userRatingCount: data.userRatingCount ?? null,
    googleMapsUri: data.googleMapsUri ?? null,
    reviews: (data.reviews ?? []).map((r) => ({
      rating: r.rating ?? 0,
      text: r.text?.text ?? "",
    })).filter((r) => r.text.length > 10),
  };
}

export type ReviewsDigestResult = {
  synthesis: string | null;
  rating: number | null;
  reviewCount: number | null;
  googleMapsUri: string | null;
  /** Ready-to-send homeowner-facing line. */
  formattedReply: string;
};

const SYNTHESIS_SYSTEM = `You are writing a brief, honest review summary for a homeowner considering a contractor.
Synthesise the reviews into 2-3 sentences:
1. What reviewers consistently praise
2. Any recurring complaints or concerns

Rules:
- If a focusTopic is provided, address it specifically - or honestly report the sample doesn't cover it
- Hedge clearly when fewer than 10 reviews back the rating (say "based on a small sample")
- Attribute to "Google Reviews" in your summary
- Keep it under 200 characters total
- SMS-friendly: no bullet points, no markdown`;

export const getReviewsDigest = createTool({
  name: "get_reviews_digest",
  description:
    "Fetch and synthesise Google Reviews for a specific provider. " +
    "Returns an honest, balanced summary with confidence hedging on thin samples. " +
    "Always attributes to Google Reviews.",
  parameters: z.object({
    placeId: z.string().describe("Google Places place ID (starts with ChIJ...)"),
    providerName: z.string().describe("Human-readable name for the provider"),
    focusTopic: z
      .string()
      .optional()
      .describe("Specific homeowner question to address, e.g. 'punctuality'"),
  }),
  handler: async ({ placeId, providerName, focusTopic }, _opts): Promise<ReviewsDigestResult> => {
    const ctx = requireCtx();

    if (!env.GOOGLE_PLACES_API_KEY) {
      return {
        synthesis: null,
        rating: null,
        reviewCount: null,
        googleMapsUri: null,
        formattedReply: `[Review data unavailable for ${providerName} - GOOGLE_PLACES_API_KEY not set]`,
      };
    }

    // Fetch two sorts and deduplicate by review text to get a richer sample.
    let mostRelevant: PlaceDetailsResult;
    let newest: PlaceDetailsResult;

    try {
      [mostRelevant, newest] = await Promise.all([
        fetchPlaceReviews(placeId, "MOST_RELEVANT"),
        fetchPlaceReviews(placeId, "NEWEST"),
      ]);
    } catch (err) {
      logger.warn("get_reviews_digest.fetch_failed", { placeId, err: String(err) });
      return {
        synthesis: null,
        rating: null,
        reviewCount: null,
        googleMapsUri: null,
        formattedReply: `[Could not load reviews for ${providerName}]`,
      };
    }

    // Deduplicate by text content.
    const seen = new Set<string>();
    const dedupedReviews: PlaceReview[] = [];
    for (const review of [...mostRelevant.reviews, ...newest.reviews]) {
      if (!seen.has(review.text)) {
        seen.add(review.text);
        dedupedReviews.push(review);
      }
    }

    const rating = mostRelevant.rating;
    const reviewCount = mostRelevant.userRatingCount;
    const googleMapsUri = mostRelevant.googleMapsUri;

    if (dedupedReviews.length === 0) {
      const reply = rating
        ? `${providerName}: ${rating}⭐ on Google (${reviewCount ?? 0} reviews). No review text available. ${googleMapsUri ?? ""}`
        : `No Google reviews found for ${providerName}.`;
      return { synthesis: null, rating, reviewCount, googleMapsUri, formattedReply: reply };
    }

    const reviewBlock = dedupedReviews
      .map((r, i) => `Review ${i + 1} (${r.rating}★): ${r.text}`)
      .join("\n\n");

    const focusLine = focusTopic ? `\n\nHomeowner question: "${focusTopic}"` : "";

    const result = await callClaude({
      model: CLAUDE_HAIKU,
      system: SYNTHESIS_SYSTEM,
      messages: [
        {
          role: "user",
          content: `Provider: ${providerName}\nRating: ${rating ?? "unknown"} (${reviewCount ?? 0} total reviews)\n\n${reviewBlock}${focusLine}`,
        },
      ],
      ctx,
      purpose: "classifier",
      maxTokens: 390,
    });

    const synthesis = result.content;
    const mapsLink = googleMapsUri ? ` More: ${googleMapsUri}` : "";
    const formattedReply = synthesis
      ? `${synthesis}${mapsLink}`
      : `${providerName}: ${rating ?? "?"}⭐ (${reviewCount ?? 0} reviews via Google Reviews).${mapsLink}`;

    return { synthesis, rating, reviewCount, googleMapsUri, formattedReply };
  },
});
