import { Prisma } from "@prisma/client";

import { blooioAdapter } from "@/lib/channels/blooio/adapter";
import { logger } from "@/lib/logger";
import { prisma } from "@/lib/prisma";
import { VILLAGE_HOUSE_TENANT_ID } from "@/lib/constants";
import { customerStatusIdempotencyKey } from "@/lib/delivery/customer-status-sms";
import { REVIEW_BOUNCE_MESSAGE } from "@/lib/provider/review-policy";
import { buildReviewPublicUrl } from "@/lib/documents/document-delivery";
import {
  enqueueDeferredSms,
  loadAndResolveSend,
  resolvedChannelsInclude,
} from "@/lib/messaging/gate-customer-send";

const WORD_RATINGS: Record<string, number> = {
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
};

const STAR = "(?:⭐️?)";
const STAR_RUN = `(?:${STAR}\\s*){1,5}`;
const SHORT_WORD = "[\\p{L}'’]{1,20}";

const DIGIT_RATING = new RegExp(
  `^([1-5])(?:\\.0)?\\s*(?:(?:/|out\\s+of)\\s*5(?:\\.0)?)?\\s*(?:stars?)?\\s*${STAR_RUN.replace("{1,5}", "{0,5}")}$`,
  "u",
);
const WORD_RATING = /^(one|two|three|four|five)\s+stars?$/u;
const STAR_RATING = new RegExp(`^(${STAR_RUN})(?:${SHORT_WORD}(?:\\s+${SHORT_WORD})?)?$`, "u");

function countStars(text: string): number {
  return (text.match(/⭐/gu) ?? []).length;
}

/**
 * A bare rating: "5", "5.0", "5 stars", "5/5", "5 out of 5", "five stars",
 * "5 ⭐⭐⭐⭐⭐", a star run (spaced or not), or a star run followed by a word
 * or two ("⭐⭐⭐⭐⭐ Excellent experience"). Anything longer ("5 stars,
 * great job", "3 trees by Friday") is a normal message for the agent. Only
 * used inside a matched review context.
 */
export function extractRating(body: string): number | null {
  const text = body
    .trim()
    .replace(/[.!]+$/u, "")
    .trim()
    .toLowerCase();
  if (!text) return null;

  const digit = text.match(DIGIT_RATING);
  if (digit) return Number(digit[1]);

  const word = text.match(WORD_RATING);
  if (word) return WORD_RATINGS[word[1]!] ?? null;

  const stars = text.match(STAR_RATING);
  if (stars) {
    const count = countStars(stars[1]!);
    return count >= 1 && count <= 5 ? count : null;
  }

  return null;
}

type OpenReviewRequest = {
  id: string;
  provider_profile_id: string;
  booking_id: string | null;
  conversation_id: string;
  customer_phone: string;
  token: string | null;
};

/** Customer conversations only. A provider or crew text is never a rating. */
const RATING_REPLY_MODES = new Set(["homeowner_dm", "customer_group"]);

type EvidenceScope =
  | { kind: "conversation"; conversationId: string }
  | { kind: "customer"; actorId: string };

/** Dispatch keys sendReviewRequest uses for this ask's text. */
function dispatchKeysFor(request: OpenReviewRequest): string[] {
  const keys: string[] = [];
  if (request.booking_id) {
    keys.push(customerStatusIdempotencyKey(request.booking_id, "review_request"));
  }
  if (request.conversation_id.startsWith("invoice:")) {
    keys.push(customerStatusIdempotencyKey(request.conversation_id, "review_request"));
  }
  return keys;
}

/**
 * Did this ask's link reach this customer? Either an outbound message with
 * the token, or the ask's dispatch record (custom review texts were stored
 * without the link). Scoped to this conversation, or on the shared number
 * to any of the provider's threads with this customer.
 */
async function reviewLinkWasSent(
  request: OpenReviewRequest,
  scope: EvidenceScope,
): Promise<boolean> {
  if (request.token) {
    const message = await prisma.message.findFirst({
      where: {
        ...(scope.kind === "conversation"
          ? { conversationId: scope.conversationId }
          : {
              conversation: {
                tenantId: request.provider_profile_id,
                participants: { some: { actorId: scope.actorId } },
              },
            }),
        direction: "outbound",
        body: { contains: request.token },
      },
      select: { id: true },
    });
    if (message) return true;
  }

  const keys = dispatchKeysFor(request);
  if (keys.length === 0) return false;
  const events = await prisma.conversationEvent.findMany({
    where: {
      tenantId: request.provider_profile_id,
      OR: keys.map((key) => ({
        metadata: { path: ["dispatchIdempotencyKey"], equals: key },
      })),
    },
    select: { conversationId: true, customerActorId: true },
    take: 5,
  });
  for (const event of events) {
    if (scope.kind === "conversation") {
      if (event.conversationId === scope.conversationId) return true;
      continue;
    }
    if (event.customerActorId === scope.actorId) return true;
    const participant = await prisma.conversationParticipant.findFirst({
      where: { conversationId: event.conversationId, actorId: scope.actorId },
      select: { id: true },
    });
    if (participant) return true;
  }
  return false;
}

async function findOpenRequestsByPhone(
  senderPhone: string,
  tenantId: string | null,
): Promise<OpenReviewRequest[]> {
  return prisma.$queryRaw<OpenReviewRequest[]>(Prisma.sql`
    SELECT id, provider_profile_id, booking_id, conversation_id, customer_phone, token
    FROM public.review_requests
    WHERE customer_phone = ${senderPhone}
      ${tenantId ? Prisma.sql`AND provider_profile_id = ${tenantId}::uuid` : Prisma.empty}
      AND status = 'waiting'
      AND (expires_at IS NULL OR expires_at > NOW())
    ORDER BY sent_at DESC
    LIMIT 20
  `);
}

/**
 * Which open review request does this rating answer, if any?
 *
 * Provider-owned thread (customer group, or a provider-tenant DM): only this
 * tenant's requests whose link went to this conversation.
 *
 * Shared-number 1:1 reply: the switchboard puts a customer's DM under the
 * house tenant, while the review text lives in the provider's thread. Look
 * across tenants by the sender's phone and answer only when exactly one
 * provider sent this customer a link. Two providers: ambiguous, fall
 * through to the normal agent.
 */
export async function matchReviewRequestForRating(opts: {
  tenantId: string;
  conversationId: string;
  mode: string;
  actorId: string;
  senderPhone: string;
}): Promise<OpenReviewRequest | null> {
  const houseThread =
    opts.mode === "homeowner_dm" && opts.tenantId === VILLAGE_HOUSE_TENANT_ID;

  if (!houseThread) {
    const open = await findOpenRequestsByPhone(opts.senderPhone, opts.tenantId);
    for (const candidate of open) {
      if (
        await reviewLinkWasSent(candidate, {
          kind: "conversation",
          conversationId: opts.conversationId,
        })
      ) {
        return candidate;
      }
    }
    return null;
  }

  const open = await findOpenRequestsByPhone(opts.senderPhone, null);
  const matched: OpenReviewRequest[] = [];
  for (const candidate of open) {
    if (candidate.provider_profile_id === VILLAGE_HOUSE_TENANT_ID) continue;
    if (await reviewLinkWasSent(candidate, { kind: "customer", actorId: opts.actorId })) {
      matched.push(candidate);
    }
  }
  const tenants = new Set(matched.map((request) => request.provider_profile_id));
  if (tenants.size !== 1) {
    if (tenants.size > 1) {
      logger.info("detect_review_reply.ambiguous_providers", {
        conversationId: opts.conversationId,
        providers: tenants.size,
      });
    }
    return null;
  }
  return matched[0] ?? null;
}

/**
 * If the inbound SMS is a bare star rating answering an open Village review
 * request (see matchReviewRequestForRating), bounce them to the link. We do
 * not write a Review from SMS. Returns matched=true so the inbound agent
 * loop can short-circuit.
 */
export async function detectReviewReply(opts: {
  tenantId: string;
  conversationId: string;
  mode: string;
  actorId: string;
  senderPhone: string;
  body: string;
  fromPhoneE164?: string | null;
}): Promise<{ matched: boolean; bounced?: boolean }> {
  if (!RATING_REPLY_MODES.has(opts.mode)) return { matched: false };
  const rating = extractRating(opts.body);
  if (rating == null) return { matched: false };

  const reviewRequest = await matchReviewRequestForRating(opts);
  if (!reviewRequest) return { matched: false };

  const reviewUrl = reviewRequest.token
    ? buildReviewPublicUrl(reviewRequest.token)
    : null;
  const bounceBody = reviewUrl
    ? `${REVIEW_BOUNCE_MESSAGE}\n\n${reviewUrl}`
    : REVIEW_BOUNCE_MESSAGE;

  try {
    const endpoint = await prisma.channelEndpoint.findFirst({
      where: {
        tenantId: reviewRequest.provider_profile_id,
        channel: "sms",
        active: true,
      },
      select: { address: true },
    });
    const fromPhone = opts.fromPhoneE164 ?? endpoint?.address;
    if (fromPhone) {
      const decision = await loadAndResolveSend({
        tenantId: reviewRequest.provider_profile_id,
        messageType: "reviewRatingBounce",
        bookingId: reviewRequest.booking_id,
        customer: { phone: opts.senderPhone },
      });
      if (decision.outcome === "block" || !resolvedChannelsInclude(decision, "text")) {
        // Logged inside loadAndResolveSend.
      } else if (decision.outcome === "defer") {
        await enqueueDeferredSms({
          tenantId: reviewRequest.provider_profile_id,
          messageType: "reviewRatingBounce",
          body: bounceBody,
          phoneE164: opts.senderPhone,
          sendAt: decision.sendAt,
          bookingId: reviewRequest.booking_id,
        });
      } else {
        await blooioAdapter.send({
          fromPhoneE164: fromPhone,
          toPhoneE164: opts.senderPhone,
          body: bounceBody,
        });
      }
    }
  } catch (err) {
    logger.warn("detect_review_reply.bounce_failed", { err: String(err) });
  }

  logger.info("detect_review_reply.bounced", {
    reviewRequestId: reviewRequest.id,
    rating,
  });

  return { matched: true, bounced: true };
}
