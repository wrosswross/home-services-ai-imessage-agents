import type { Prisma } from "@prisma/client";

import { blooioAdapter } from "@/lib/channels/blooio/adapter";
import type { BlooioSendMessageResult } from "@/lib/channels/blooio/client";
import { villageContactCardUrl } from "@/lib/contact-card/contact-card-url";
import { env } from "@/lib/env";
import {
  FIRST_SESSION_CONTACT_CARD_NOTE,
  FIRST_SESSION_PROVIDER_PITCH_INTRO,
} from "@/lib/first-session/copy";
import {
  getColdProviderPitch,
  writeColdProviderPitch,
} from "@/lib/first-session/state";
import { logger } from "@/lib/logger";
import { prisma } from "@/lib/prisma";
import { trackProspectEvent } from "@/lib/prospect/track";
import {
  COLD_ONBOARDING_CARDS,
  coldOnboardingCarouselImageUrls,
} from "@/lib/provider/onboarding-carousel";

export type ColdProviderPitchInput = {
  conversationId: string;
  fromPhoneE164: string;
  toPhoneE164: string;
  supportsImessage: boolean;
  /** The bubble before the carousel. Defaults to the generic intro. */
  intro?: string;
};

async function recordOutbound(
  conversationId: string,
  body: string,
  result: BlooioSendMessageResult,
  toolCalls: Prisma.InputJsonValue = [],
): Promise<void> {
  await prisma.message.create({
    data: {
      conversationId,
      channel: "sms",
      direction: "outbound",
      authorActorId: null,
      status: result.status === "accepted" ? "sent" : "failed",
      body,
      blooioMessageSid: result.messageSid || null,
      errorReason: result.error ?? null,
      toolCalls,
    },
  });
}

/**
 * Cold inbound provider picked "I run a home service". Before the signup link,
 * show what Village does: intro, the onboarding carousel (iMessage only), and
 * the Village contact card so later bubbles carry the logo. The signup CTA is
 * the turn's normal reply so it lands last.
 *
 * Each piece is marked in collectedFacts so a retry never resends it.
 */
export async function sendColdProviderPitch(
  input: ColdProviderPitchInput,
): Promise<void> {
  const pitch = await getColdProviderPitch(input.conversationId);
  const keyBase = `first-session-pitch:${input.conversationId}`;

  if (input.supportsImessage && !pitch.carouselSentAt) {
    const introBody = input.intro ?? FIRST_SESSION_PROVIDER_PITCH_INTRO;
    const intro = await blooioAdapter.send({
      fromPhoneE164: input.fromPhoneE164,
      toPhoneE164: input.toPhoneE164,
      body: introBody,
      idempotencyKey: `${keyBase}:intro`,
    });
    await recordOutbound(input.conversationId, introBody, intro);

    const imageUrls = coldOnboardingCarouselImageUrls();
    const carousel = await blooioAdapter.sendAttachments({
      fromPhoneE164: input.fromPhoneE164,
      toPhoneE164: input.toPhoneE164,
      attachmentUrls: imageUrls,
      idempotencyKey: `${keyBase}:carousel`,
    });
    await recordOutbound(input.conversationId, "Onboarding carousel", carousel, [
      {
        type: "onboarding_carousel",
        imageUrls,
        cardIds: COLD_ONBOARDING_CARDS.map((card) => card.id),
      },
    ]);
    if (carousel.status === "accepted") {
      const messageIds =
        carousel.messageIds && carousel.messageIds.length > 0
          ? carousel.messageIds
          : carousel.messageSid
            ? [carousel.messageSid]
            : [];
      await writeColdProviderPitch(input.conversationId, {
        carouselSentAt: new Date().toISOString(),
        carouselMessageSid: carousel.messageSid || null,
        carouselMessageIds: messageIds,
        carouselImageUrls: imageUrls,
      });
    } else {
      logger.warn("first_session.pitch_carousel_failed", {
        conversationId: input.conversationId,
        error: carousel.error,
      });
    }
  }

  if (!pitch.contactCardSentAt) {
    const vcardUrl = villageContactCardUrl(env.APP_URL, input.fromPhoneE164);
    const card = await blooioAdapter.sendContactCard({
      fromPhoneE164: input.fromPhoneE164,
      toPhoneE164: input.toPhoneE164,
      noteText: FIRST_SESSION_CONTACT_CARD_NOTE,
      vcardUrl,
      idempotencyKey: `${keyBase}:vcard`,
    });
    await recordOutbound(input.conversationId, FIRST_SESSION_CONTACT_CARD_NOTE, card, [
      { type: "contact_card", vcardUrl },
    ]);
    if (card.status === "accepted") {
      await writeColdProviderPitch(input.conversationId, {
        contactCardSentAt: new Date().toISOString(),
      });
    } else {
      logger.warn("first_session.pitch_contact_card_failed", {
        conversationId: input.conversationId,
        error: card.error,
      });
    }
  }

  if (!pitch.carouselSentAt && !pitch.contactCardSentAt) {
    await trackProspectEvent(input.conversationId, "prospect_pitch_sent", {
      imessage: input.supportsImessage,
    });
  }
}
