import { Prisma } from "@prisma/client";

import { stripEmDashes } from "@/agents/shared/strip-em-dashes";
import { runProviderAgent } from "@/agents/provider/run";
import { dmConversationSid } from "@/lib/channels/conversation-sid";
import { blooioSendSmsPreferLinkPreview } from "@/lib/delivery/sms-link-preview";
import { getSmsSenderAddress } from "@/lib/delivery/sms-sender";
import { logger } from "@/lib/logger";
import { prisma } from "@/lib/prisma";
import { resolveContext } from "@/lib/resolver";
import { runProspectAgent } from "@/agents/prospect/run";
import { getOrCreateSignupDraft } from "@/lib/prospect/draft";
import { trackProspectEvent } from "@/lib/prospect/track";
import {
  findColdProviderPitchByMessageId,
  writeColdProviderPitch,
} from "@/lib/first-session/state";
import {
  COLD_ONBOARDING_CARDS,
  coldOnboardingCardAt,
  coldOnboardingCardFallback,
  coldOnboardingCardInstruction,
  type ColdOnboardingCardId,
  isOnboardingThumbsUp,
  onboardingCardAt,
  onboardingCardIndex,
  onboardingFallbackReply,
  type OnboardingCardId,
} from "@/lib/provider/onboarding-carousel";

export type OnboardingReactionInput = {
  messageId: string;
  sender: string;
  to: string;
  reaction: string;
  action: "add" | "remove";
  partIndex: number | null;
  attachmentIndex: number | null;
  direction: string | null;
};

export type OnboardingReactionResult =
  | { status: "ignored"; reason: string }
  | { status: "duplicate" }
  | {
      status: "started";
      cardId: OnboardingCardId | ColdOnboardingCardId;
      messageSid: string;
    };

function isUniqueConflict(err: unknown): boolean {
  return (
    err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002"
  );
}

/**
 * Store the tapback, and when it is a thumbs-up on an onboarding card,
 * run the provider agent and text the reply. The instruction is not saved
 * as something the provider typed.
 */
export async function startOnboardingCardPath(
  input: OnboardingReactionInput,
): Promise<OnboardingReactionResult> {
  const partIndex = input.partIndex ?? -1;
  try {
    await prisma.inboundReaction.create({
      data: {
        externalMessageId: input.messageId,
        senderPhone: input.sender,
        reaction: input.reaction,
        action: input.action,
        partIndex,
        attachmentIndex: input.attachmentIndex,
      },
    });
  } catch (err) {
    if (!isUniqueConflict(err)) throw err;
  }

  if (input.direction === "outbound") {
    return { status: "ignored", reason: "outbound" };
  }
  if (input.action !== "add" || !isOnboardingThumbsUp(input.reaction)) {
    return { status: "ignored", reason: "not_thumbs_up" };
  }

  const prefs = await prisma.providerPreferences.findFirst({
    where: {
      OR: [
        { onboardingCarouselMessageSid: input.messageId },
        {
          onboardingCarouselMessageIds: {
            array_contains: input.messageId,
          },
        },
      ],
    },
    select: {
      tenantId: true,
      preferredLanguage: true,
      onboardingCardChoice: true,
      onboardingCarouselMessageSid: true,
      onboardingCarouselMessageIds: true,
    },
  });
  if (!prefs) {
    return startColdOnboardingCard(input);
  }

  const index = onboardingCardIndex({
    messageId: input.messageId,
    carouselMessageSid: prefs.onboardingCarouselMessageSid,
    carouselMessageIds: prefs.onboardingCarouselMessageIds,
    partIndex: input.partIndex,
    attachmentIndex: input.attachmentIndex,
  });
  const card = index == null ? null : onboardingCardAt(index);
  if (!card) return { status: "ignored", reason: "unknown_card" };

  if (prefs.onboardingCardChoice === card.id) {
    return { status: "duplicate" };
  }

  const fromPhone = (await getSmsSenderAddress(prefs.tenantId)) ?? input.to;
  if (!fromPhone) {
    throw new Error("onboarding_card_sender_missing");
  }

  const ctx = await resolveContext({
    channel: "sms",
    fromPhoneE164: input.sender,
    toPhoneE164: fromPhone,
    blooioMessageSid: `reaction:${input.messageId}:${card.id}`,
    blooioConversationSid: dmConversationSid(input.sender, fromPhone),
    body: "",
    receivedAt: new Date(),
  });
  if (!ctx || ctx.mode !== "provider_dm" || ctx.tenantId !== prefs.tenantId) {
    logger.info("onboarding_card.context_mismatch", {
      tenantId: prefs.tenantId,
      mode: ctx?.mode ?? null,
    });
    return { status: "ignored", reason: "not_provider_thread" };
  }

  const agentResult = await runProviderAgent(ctx, card.instruction);
  const raw = agentResult.text?.trim()
    ? agentResult.text
    : onboardingFallbackReply(card.id, prefs.preferredLanguage);
  const replyBody = stripEmDashes(raw).trim();
  if (!replyBody) {
    throw new Error("onboarding_card_empty_reply");
  }

  const sendResult = await blooioSendSmsPreferLinkPreview({
    fromPhoneE164: fromPhone,
    toPhoneE164: input.sender,
    body: replyBody,
    idempotencyKey: `onboarding-card:${prefs.tenantId}:${card.id}`,
  });
  if (sendResult.status !== "accepted") {
    throw new Error(sendResult.error ?? "onboarding_card_send_failed");
  }

  await prisma.message.create({
    data: {
      conversationId: ctx.conversationId,
      channel: "sms",
      direction: "outbound",
      authorActorId: null,
      status: "sent",
      body: replyBody,
      blooioMessageSid: sendResult.messageSid || null,
      toolCalls: (agentResult.toolCalls ?? []) as Prisma.InputJsonValue,
    },
  });

  await prisma.providerPreferences.update({
    where: { tenantId: prefs.tenantId },
    data: { onboardingCardChoice: card.id },
  });

  await prisma.inboundReaction.updateMany({
    where: {
      externalMessageId: input.messageId,
      senderPhone: input.sender,
      reaction: input.reaction,
      action: input.action,
      partIndex,
    },
    data: { handled: true },
  });

  await prisma.conversation.update({
    where: { id: ctx.conversationId },
    data: { lastOutboundAt: new Date() },
  });

  return {
    status: "started",
    cardId: card.id,
    messageSid: sendResult.messageSid,
  };
}

/**
 * 👍 on a carousel sent before signup (first-session provider pitch). There is
 * no tenant yet, so the prospect agent picks up the card: it starts a sample
 * quote or shows the feature, and collects signup details as it goes.
 */
async function startColdOnboardingCard(
  input: OnboardingReactionInput,
): Promise<OnboardingReactionResult> {
  const match = await findColdProviderPitchByMessageId(input.messageId);
  if (!match) {
    return { status: "ignored", reason: "not_onboarding_carousel" };
  }

  const index = onboardingCardIndex({
    messageId: input.messageId,
    carouselMessageSid: match.pitch.carouselMessageSid ?? null,
    carouselMessageIds: match.pitch.carouselMessageIds,
    partIndex: input.partIndex,
    attachmentIndex: input.attachmentIndex,
    cardCount: COLD_ONBOARDING_CARDS.length,
  });
  const card = index == null ? null : coldOnboardingCardAt(index);
  if (!card) return { status: "ignored", reason: "unknown_card" };
  if (match.pitch.cardChoice === card.id) return { status: "duplicate" };
  if (!input.to) throw new Error("onboarding_card_sender_missing");

  const ctx = await resolveContext({
    channel: "sms",
    fromPhoneE164: input.sender,
    toPhoneE164: input.to,
    blooioMessageSid: `reaction:${input.messageId}:${card.id}`,
    blooioConversationSid: dmConversationSid(input.sender, input.to),
    body: "",
    receivedAt: new Date(),
  });
  if (!ctx || ctx.conversationId !== match.conversationId) {
    logger.info("onboarding_card.cold_context_mismatch", {
      conversationId: match.conversationId,
      resolved: ctx?.conversationId ?? null,
    });
    return { status: "ignored", reason: "not_prospect_thread" };
  }

  const draft = await getOrCreateSignupDraft({
    phoneE164: input.sender,
    conversationId: match.conversationId,
  });
  const agentResult = await runProspectAgent(
    ctx,
    coldOnboardingCardInstruction(card.id),
    draft.id,
  );
  const raw = agentResult.text?.trim()
    ? agentResult.text
    : coldOnboardingCardFallback(card.id);
  const replyBody = stripEmDashes(raw).trim();
  if (!replyBody) throw new Error("onboarding_card_empty_reply");

  const sendResult = await blooioSendSmsPreferLinkPreview({
    fromPhoneE164: input.to,
    toPhoneE164: input.sender,
    body: replyBody,
    idempotencyKey: `cold-onboarding-card:${match.conversationId}:${card.id}`,
  });
  if (sendResult.status !== "accepted") {
    throw new Error(sendResult.error ?? "onboarding_card_send_failed");
  }

  await prisma.message.create({
    data: {
      conversationId: match.conversationId,
      channel: "sms",
      direction: "outbound",
      authorActorId: null,
      status: "sent",
      body: replyBody,
      blooioMessageSid: sendResult.messageSid || null,
      toolCalls: (agentResult.toolCalls ?? []) as Prisma.InputJsonValue,
    },
  });
  await writeColdProviderPitch(match.conversationId, { cardChoice: card.id });
  void trackProspectEvent(match.conversationId, "prospect_card_reacted", {
    card: card.id,
  });
  await prisma.inboundReaction.updateMany({
    where: {
      externalMessageId: input.messageId,
      senderPhone: input.sender,
      reaction: input.reaction,
      action: input.action,
      partIndex: input.partIndex ?? -1,
    },
    data: { handled: true },
  });
  await prisma.conversation.update({
    where: { id: match.conversationId },
    data: { lastOutboundAt: new Date() },
  });

  return { status: "started", cardId: card.id, messageSid: sendResult.messageSid };
}
