// Pre-generation checks for a hot inbound turn. Each one can change the
// reply (or end the turn), so they run inside the hot step, before the agent.

import { applyContactTokenFromBody } from "@/lib/contact-token-inbound";
import { isSignupKeyword } from "@/lib/first-session/signup-keyword";
import {
  backfillProviderLink,
  resolvePendingProviderLink,
} from "@/lib/inbox/backfill-provider-link";
import { refreshDetectedConversationLanguage } from "@/lib/locale/preferred-language";
import { logger } from "@/lib/logger";
import { prisma } from "@/lib/prisma";
import { detectReviewReply } from "@/lib/provider/detect-review-reply";
import type { Ctx } from "@/lib/resolver";

export type ProviderLinkOutcome =
  | { kind: "linked"; cleanBody: string }
  | { kind: "question"; question: string };

/**
 * homeowner_dm: link the thread to a provider from a Contact-button token, a
 * pending multi-match answer, or prior history. Returns the body the agent
 * should see (token stripped), or the clarifying question to send instead.
 */
export async function resolveHomeownerProviderLink(
  ctx: Ctx,
  body: string,
): Promise<ProviderLinkOutcome> {
  const token = await applyContactTokenFromBody({
    conversationId: ctx.conversationId,
    actorId: ctx.actorId,
    body,
    mode: ctx.mode,
  });
  if (token) {
    logger.info("inbound.contact_token_linked", {
      conversationId: ctx.conversationId,
      providerProfileId: token.linkedProviderProfileId,
    });
    return { kind: "linked", cleanBody: token.strippedBody };
  }
  // Resolve a pending multi-match clarification first (deterministic).
  const pending = await resolvePendingProviderLink({
    conversationId: ctx.conversationId,
    actorId: ctx.actorId,
    body,
  });
  if (pending.status === "linked") {
    logger.info("inbound.provider_link_disambiguated", {
      conversationId: ctx.conversationId,
      providerProfileId: pending.linkedProviderProfileId,
      businessName: pending.businessName,
    });
    return { kind: "linked", cleanBody: body };
  }
  // A signup keyword (JOIN, WASH...) is someone signing up from an ad, so the
  // signup script runs even if this phone was once a provider's customer.
  // A tester texted WASH and got "the assistant for" a business
  // he had booked as a test customer, never the pitch.
  if (isSignupKeyword(body)) {
    logger.info("inbound.provider_link_skipped_signup_keyword", {
      conversationId: ctx.conversationId,
    });
    return { kind: "linked", cleanBody: body };
  }
  // No token: attribute the house-tenant homeowner thread from prior
  // bookings / quotes / CRM / provider-tenant threads.
  const backfill = await backfillProviderLink({
    conversationId: ctx.conversationId,
    actorId: ctx.actorId,
    tenantId: ctx.tenantId,
    mode: ctx.mode,
  });
  if (backfill.status === "linked") {
    logger.info("inbound.provider_link_backfilled", {
      conversationId: ctx.conversationId,
      providerProfileId: backfill.linkedProviderProfileId,
      businessName: backfill.businessName,
    });
  } else if (backfill.status === "needs_disambiguation") {
    return { kind: "question", question: backfill.question };
  }
  return { kind: "linked", cleanBody: body };
}

/** A different trade than the active need: close it and clear its cards. */
async function runHomeownerPivot(ctx: Ctx, cleanBody: string): Promise<void> {
  const { inferTradeFromText } = await import("@/lib/leads/pivot-detection");

  const activeNeed = await prisma.conversationNeed.findFirst({
    where: { conversationId: ctx.conversationId, status: "cards_sent" },
    orderBy: { updatedAt: "desc" },
    select: { id: true, category: true },
  });
  if (!activeNeed?.category) return;

  const inferred = inferTradeFromText(cleanBody);
  if (!inferred || inferred === activeNeed.category) return;

  await prisma.conversationNeed.update({
    where: { id: activeNeed.id },
    data: { status: "closed" },
  });

  const existing = await prisma.conversationContext.findUnique({
    where: { conversationId: ctx.conversationId },
    select: { collectedFacts: true },
  });
  if (existing) {
    const facts = (existing.collectedFacts ?? {}) as Record<string, unknown>;
    const { provider_results: _, ...rest } = facts;
    await prisma.conversationContext.update({
      where: { conversationId: ctx.conversationId },
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      data: { collectedFacts: rest as any },
    });
  }

  logger.info("inbound.trade_pivot_detected", {
    conversationId: ctx.conversationId,
    from: activeNeed.category,
    to: inferred,
  });
}

/**
 * Language refresh, homeowner trade pivot and review-star detection. The
 * first two shape the prompt; a matched rating ends the turn. Language and
 * pivot both rewrite conversation_contexts.collected_facts, so they stay in
 * sequence; review detection touches neither and runs alongside.
 */
export async function prepareAgentTurn(opts: {
  ctx: Ctx;
  cleanBody: string;
  senderPhone: string;
  villagePhone: string;
  pivot: boolean;
  detectReview: boolean;
}): Promise<{ reviewMatched: boolean; bounced?: boolean }> {
  const { ctx, cleanBody } = opts;
  const facts = async () => {
    if (ctx.mode === "provider_dm" || ctx.mode === "homeowner_dm") {
      await refreshDetectedConversationLanguage(ctx.conversationId, cleanBody, {
        tenantId: ctx.tenantId,
        mode: ctx.mode,
      });
    }
    if (opts.pivot && ctx.mode === "homeowner_dm") {
      await runHomeownerPivot(ctx, cleanBody);
    }
  };
  const review = opts.detectReview
    ? detectReviewReply({
        tenantId: ctx.tenantId,
        conversationId: ctx.conversationId,
        mode: ctx.mode,
        actorId: ctx.actorId,
        senderPhone: opts.senderPhone,
        body: cleanBody,
        fromPhoneE164: opts.villagePhone,
      })
    : Promise.resolve({ matched: false as const, bounced: undefined });
  const [, reviewReply] = await Promise.all([facts(), review]);
  return { reviewMatched: reviewReply.matched, bounced: reviewReply.bounced };
}
