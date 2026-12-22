// Prospect reviews tools: find their Google listing, then compare it to the
// top pros nearby and send the reviews card.

import { createTool } from "@inngest/agent-kit";
import { z } from "zod";

import { prisma } from "@/lib/prisma";
import {
  buildReviewsCardUrl,
  buildReviewsQuery,
  buildReviewsReport,
  describeReviewsReport,
  findBusinessCandidates,
  saveReviewsLookup,
} from "@/lib/prospect/reviews-report";
import { sendProspectImage } from "@/lib/prospect/send-image";
import { formatToolFailed, formatToolOk } from "@/lib/tools/shared/format-tool-result";

export function buildReviewsTools(draftId: string) {
  const findMyBusiness = createTool({
    name: "find_my_business",
    description:
      "Look up the provider's Google listing by business name and town. Returns up to 3 matches " +
      "with addresses. If more than one could be theirs, ask which one before calling reviews_report.",
    parameters: z.object({ businessName: z.string(), area: z.string() }),
    handler: async ({ businessName, area }) => {
      const matches = await findBusinessCandidates(businessName, area);
      if (matches.length === 0) {
        return "No Google listing found. Ask if it's listed under another name, or tell them a Google profile is free and the first thing to set up.";
      }
      return matches
        .map(
          (m, i) =>
            `${i + 1}. ${m.name}, ${m.address ?? "no address"}, ${m.rating ?? "no"} stars (${m.reviewCount} reviews) placeId=${m.placeId}`,
        )
        .join("\n");
    },
  });

  const reviewsReport = createTool({
    name: "reviews_report",
    description:
      "Compare the provider's Google reviews with the top pros a homeowner would see when searching " +
      "their trade and town. Sends them a reviews card image, then returns the facts for your reply: " +
      "rank, the review gap, what's missing from their profile, and their review link. " +
      "Close by explaining Village asks every customer for a review after they pay.",
    parameters: z.object({
      placeId: z.string().describe("From find_my_business"),
      trade: z.string().describe("What a homeowner would search, e.g. 'lawn care'"),
      area: z.string().describe("Town and state, e.g. 'Decatur, GA'"),
    }),
    handler: async ({ placeId, trade, area }) => {
      const draft = await prisma.providerSignupDraft.findUnique({ where: { id: draftId } });
      if (!draft) return formatToolFailed("signup draft not found");
      const query = buildReviewsQuery(trade, area);
      const report = await buildReviewsReport(placeId, query);
      if (!report) return formatToolFailed("couldn't load that Google listing right now");
      const token = await saveReviewsLookup(draft, placeId, query);
      const sent = await sendProspectImage({
        draft,
        imageUrl: buildReviewsCardUrl(token),
        label: "Reviews card",
        idempotencyKey: `prospect-reviews-card:${draftId}:${placeId}:${query}`,
      });
      return formatToolOk(
        `${sent ? "Reviews card image already sent above your reply." : "Card could not be sent; do not mention it."}\n` +
          describeReviewsReport(report) +
          "\nOffer to write a review-request text they can send their last few customers tonight, with their review link.",
      );
    },
  });

  return [findMyBusiness, reviewsReport];
}
