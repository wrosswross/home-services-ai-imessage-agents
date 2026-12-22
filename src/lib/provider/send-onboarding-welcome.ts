import type { Prisma } from "@prisma/client";

import { blooioAdapter } from "@/lib/channels/blooio/adapter";
import type { BlooioSendMessageResult } from "@/lib/channels/blooio/client";
import { blooioGetContactCapabilities } from "@/lib/channels/blooio/v2-resources";
import { dmConversationSid } from "@/lib/channels/conversation-sid";
import { villageContactCardUrl } from "@/lib/contact-card/contact-card-url";
import { getSmsSenderAddress } from "@/lib/delivery/sms-sender";
import { env } from "@/lib/env";
import {
  getColdProviderPitch,
  type ColdProviderPitchState,
} from "@/lib/first-session/state";
import { ensureProviderThread } from "@/lib/inbox/ensure-provider-thread";
import {
  IOS_APP_INSTALL_URL,
  loadSignupCarryOver,
  markSignupDraftClaimed,
} from "@/lib/prospect/draft";
import { prisma } from "@/lib/prisma";
import { recordOutboundSms } from "@/lib/provider/record-outbound-sms";
import {
  buildImessageGreeting,
  onboardingCarouselImageUrls,
  ONBOARDING_CARDS,
} from "@/lib/provider/onboarding-carousel";

// The welcome is the owner's first text from Village, so it follows the
// language set on their account (done-for-you setups set it before this runs).
export function contactCardNote(preferredLanguage?: string | null): string {
  return preferredLanguage === "es"
    ? "Aquí está mi tarjeta de contacto de Village."
    : "Here is my Village contact card.";
}

function buildWelcomeText(
  firstName: string,
  preferredLanguage?: string | null,
): string {
  const name = firstName.trim();
  if (preferredLanguage === "es") {
    return [
      `${name ? `Hola ${name}, ` : "Hola, "}¡bienvenido a Village! Soy tu asistente de Village.`,
      "Escríbeme aquí cuando quieras para manejar tus trabajos, clientes, cotizaciones, facturas y horario.",
      "En un momento te mando mi tarjeta de contacto. Te recomendamos guardarla para que siempre sepas que somos nosotros y puedas contactar a Village cuando necesites ayuda.",
    ].join(" ");
  }
  const greeting = name ? `Hi ${name}, ` : "Hi, ";
  return [
    `${greeting}welcome to Village! I'm your Village assistant.`,
    "You can text me here anytime to manage your jobs, customers, quotes, invoices, and schedule.",
    "I'll send you my contact card shortly. We recommend saving it so you always know it's us and can easily reach Village whenever you need help.",
  ].join(" ");
}

/**
 * Welcome for someone who started by text: name what is already waiting in
 * their account, then the App Store link for the iPhone app.
 */
export function buildTextFirstWelcome(
  firstName: string,
  carryOver: { quoteCustomers: string[]; customerCount: number },
): string {
  const name = firstName.trim();
  const quotes = carryOver.quoteCustomers;
  const count = carryOver.customerCount;
  const waiting: string[] = [];
  if (quotes.length === 1) waiting.push(`your quote for ${quotes[0]}`);
  else if (quotes.length > 1) waiting.push(`your ${quotes.length} quotes`);
  if (count > 0)
    waiting.push(`your ${count} ${count === 1 ? "customer" : "customers"}`);

  const lead = name ? `You're all set, ${name}.` : "You're all set.";
  let ready = "";
  if (waiting.length > 0) {
    const plural = waiting.length > 1 || quotes.length > 1 || count > 1;
    const phrase = waiting.join(" and ");
    ready = ` ${phrase.charAt(0).toUpperCase()}${phrase.slice(1)} ${plural ? "are" : "is"} in your account.`;
  }
  return `${lead}${ready} Get the iPhone app: ${IOS_APP_INSTALL_URL}`;
}

async function recordOutboundMessage(input: {
  tenantId: string;
  conversationId: string;
  body: string;
  result: BlooioSendMessageResult;
  toolCalls?: Prisma.InputJsonValue;
}): Promise<void> {
  const recorded = await recordOutboundSms(input);
  if (!recorded.accepted) {
    throw new Error(recorded.error ?? "provider_welcome_sms_failed");
  }
}

/**
 * The carousel / contact card this phone already got as a cold inbound
 * provider, before signing up. Keyed by the shared-line DM thread.
 */
async function loadColdPitch(
  providerPhoneE164: string,
): Promise<ColdProviderPitchState> {
  const sharedLine = env.BLOOIO_DEFAULT_NUMBER;
  if (!sharedLine) return {};
  const conversation = await prisma.conversation.findUnique({
    where: { blooioSid: dmConversationSid(providerPhoneE164, sharedLine) },
    select: { id: true },
  });
  if (!conversation) return {};
  return getColdProviderPitch(conversation.id);
}

/** Send the provider's one-time welcome text, iMessage carousel, and vCard. */
export async function sendProviderOnboardingWelcome(input: {
  tenantId: string;
  providerActorId: string;
  providerPhoneE164: string;
  ownerFirstName: string;
}): Promise<void> {
  // Read inside the send step so an Inngest retry sees markers written by a
  // partially successful prior attempt instead of replaying stale step data.
  const welcomeState = await prisma.providerPreferences.findUnique({
    where: { tenantId: input.tenantId },
    select: {
      welcomeSmsSentAt: true,
      contactCardSentAt: true,
      onboardingCarouselSentAt: true,
      preferredLanguage: true,
    },
  });
  const senderPhoneE164 = await getSmsSenderAddress(input.tenantId);
  if (!senderPhoneE164) {
    throw new Error("provider_welcome_sms_sender_missing");
  }

  const conversationId = await ensureProviderThread({
    tenantId: input.tenantId,
    providerActorId: input.providerActorId,
    providerPhoneE164: input.providerPhoneE164,
  });

  // A text-first signup: close out the /join link now the account exists.
  await markSignupDraftClaimed({
    phoneE164: input.providerPhoneE164,
    providerProfileId: input.tenantId,
  });

  // Already pitched before signup: skip resending the carousel and vCard. The
  // cold carousel is a different card set, so its message ids stay with the
  // cold pitch (a later 👍 on it is answered from there), not on prefs.
  const coldPitch =
    welcomeState?.onboardingCarouselSentAt && welcomeState?.contactCardSentAt
      ? {}
      : await loadColdPitch(input.providerPhoneE164);
  if (coldPitch.carouselSentAt && !welcomeState?.onboardingCarouselSentAt) {
    await prisma.providerPreferences.update({
      where: { tenantId: input.tenantId },
      data: { onboardingCarouselSentAt: new Date(coldPitch.carouselSentAt) },
    });
  }
  if (coldPitch.contactCardSentAt && !welcomeState?.contactCardSentAt) {
    await prisma.providerPreferences.update({
      where: { tenantId: input.tenantId },
      data: { contactCardSentAt: new Date(coldPitch.contactCardSentAt) },
    });
  }
  const carouselAlreadySent = Boolean(
    welcomeState?.onboardingCarouselSentAt || coldPitch.carouselSentAt,
  );
  const contactCardAlreadySent = Boolean(
    welcomeState?.contactCardSentAt || coldPitch.contactCardSentAt,
  );

  const capabilities = await blooioGetContactCapabilities(
    input.providerPhoneE164,
  );
  const supportsImessage = capabilities?.imessage === true;

  if (!welcomeState?.welcomeSmsSentAt) {
    const carryOver = await loadSignupCarryOver(input.providerPhoneE164);
    const body = carryOver
      ? buildTextFirstWelcome(input.ownerFirstName, carryOver)
      : supportsImessage
        ? buildImessageGreeting(
            input.ownerFirstName,
            welcomeState?.preferredLanguage,
          )
        : buildWelcomeText(
            input.ownerFirstName,
            welcomeState?.preferredLanguage,
          );
    const result = await blooioAdapter.send({
      fromPhoneE164: senderPhoneE164,
      toPhoneE164: input.providerPhoneE164,
      body,
      idempotencyKey: `onboarding-welcome:${input.tenantId}`,
    });
    await recordOutboundMessage({
      tenantId: input.tenantId,
      conversationId,
      body,
      result,
    });
    await prisma.providerPreferences.update({
      where: { tenantId: input.tenantId },
      data: { welcomeSmsSentAt: new Date() },
    });
  }

  if (supportsImessage && !carouselAlreadySent) {
    const imageUrls = onboardingCarouselImageUrls(
      welcomeState?.preferredLanguage,
    );
    const result = await blooioAdapter.sendAttachments({
      fromPhoneE164: senderPhoneE164,
      toPhoneE164: input.providerPhoneE164,
      attachmentUrls: imageUrls,
      idempotencyKey: `onboarding-carousel:${input.tenantId}`,
    });
    await recordOutboundMessage({
      tenantId: input.tenantId,
      conversationId,
      body: "Onboarding carousel",
      result,
      toolCalls: [
        {
          type: "onboarding_carousel",
          imageUrls,
          cardIds: ONBOARDING_CARDS.map((card) => card.id),
        },
      ],
    });
    const messageIds =
      result.messageIds && result.messageIds.length > 0
        ? result.messageIds
        : result.messageSid
          ? [result.messageSid]
          : [];
    await prisma.providerPreferences.update({
      where: { tenantId: input.tenantId },
      data: {
        onboardingCarouselSentAt: new Date(),
        onboardingCarouselMessageSid: result.messageSid || null,
        onboardingCarouselMessageIds: messageIds,
        onboardingCarouselImageUrls: imageUrls,
      },
    });
  } else if (
    capabilities != null &&
    !supportsImessage &&
    !carouselAlreadySent
  ) {
    // Known SMS/RCS. Record the skip so a later provision does not send images.
    await prisma.providerPreferences.update({
      where: { tenantId: input.tenantId },
      data: { onboardingCarouselSentAt: new Date() },
    });
  }

  if (!contactCardAlreadySent) {
    const noteText = contactCardNote(welcomeState?.preferredLanguage);
    const vcardUrl = villageContactCardUrl(env.APP_URL, senderPhoneE164);
    const result = await blooioAdapter.sendContactCard({
      fromPhoneE164: senderPhoneE164,
      toPhoneE164: input.providerPhoneE164,
      noteText,
      vcardUrl,
      idempotencyKey: `onboarding-vcard:${input.tenantId}`,
    });
    await recordOutboundMessage({
      tenantId: input.tenantId,
      conversationId,
      body: noteText,
      result,
      toolCalls: [{ type: "contact_card", vcardUrl }],
    });
    await prisma.providerPreferences.update({
      where: { tenantId: input.tenantId },
      data: { contactCardSentAt: new Date() },
    });
  }

  await prisma.conversation.update({
    where: { id: conversationId },
    data: { lastOutboundAt: new Date() },
  });
}
