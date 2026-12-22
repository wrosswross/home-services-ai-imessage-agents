import { formatActorDisplayName } from "@/lib/inbox/actor-display";
import { messageBodyText, toInboxChannel } from "@/lib/inbox/format-thread-preview";
import { loadCustomerPreferredLanguage } from "@/lib/locale/preferred-language";
import type { SupportedLanguage } from "@/lib/locale/types";
import { languageLabel } from "@/lib/locale/translate-message";
import { prisma } from "@/lib/prisma";

export type ProviderActiveCustomerContext = {
  customerActorId: string;
  referencedConversationId: string;
  contactDisplayName: string;
  channel: "sms" | "email";
  email: string | null;
  phoneE164: string | null;
  summary: string | null;
  preferredLanguage: SupportedLanguage;
};

function clip(text: string | null | undefined, max = 240): string | null {
  if (!text) return null;
  const cleaned = text.trim();
  if (!cleaned) return null;
  return cleaned.length <= max ? cleaned : `${cleaned.slice(0, max - 1)}…`;
}

function readString(facts: Record<string, unknown>, key: string): string | null {
  const value = facts[key];
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

/** Load active customer thread stored on a provider_dm conversation. */
export async function loadProviderActiveCustomerContext(
  providerConversationId: string,
  tenantId: string,
): Promise<ProviderActiveCustomerContext | null> {
  const convContext = await prisma.conversationContext.findUnique({
    where: { conversationId: providerConversationId },
    select: { collectedFacts: true },
  });

  const facts = (convContext?.collectedFacts ?? {}) as Record<string, unknown>;
  const referencedConversationId = readString(facts, "referencedConversationId");
  const customerActorId = readString(facts, "customerActorId");

  if (!referencedConversationId || !customerActorId) {
    return null;
  }

  const [actor, thread] = await Promise.all([
    // Homeowner actors are not tenant-scoped (tenantId is null); scope via the
    // referenced conversation below instead.
    prisma.actor.findFirst({
      where: { id: customerActorId, kind: "homeowner" },
      select: {
        kind: true,
        firstName: true,
        lastName: true,
        email: true,
        phoneE164: true,
      },
    }),
    prisma.conversation.findFirst({
      where: {
        id: referencedConversationId,
        tenantId,
        active: true,
      },
      select: {
        primaryChannel: true,
        messages: {
          where: { direction: "inbound" },
          orderBy: { createdAt: "desc" },
          take: 1,
          select: { channel: true, body: true, bodyText: true },
        },
      },
    }),
  ]);

  if (!actor || !thread) return null;

  const preferredLanguage = await loadCustomerPreferredLanguage(
    tenantId,
    customerActorId,
    referencedConversationId,
  );

  const display = formatActorDisplayName(actor);
  const latestInbound = thread.messages[0];
  const summary =
    readString(facts, "active_customer_summary") ??
    clip(
      latestInbound
        ? messageBodyText({
            channel: toInboxChannel(latestInbound.channel),
            body: latestInbound.body,
            bodyText: latestInbound.bodyText,
          })
        : null,
    );

  return {
    customerActorId,
    referencedConversationId,
    contactDisplayName: display.displayName,
    channel: toInboxChannel(thread.primaryChannel),
    email: actor.email,
    phoneE164: actor.phoneE164,
    summary,
    preferredLanguage,
  };
}

export function buildProviderActiveCustomerContextBlock(
  context: ProviderActiveCustomerContext,
): string {
  const lines = [
    "## Active customer thread",
    "The provider is likely continuing this Needs You / notify inquiry.",
    `- Customer: ${context.contactDisplayName} (actor id: ${context.customerActorId})`,
    `- Customer thread: ${context.referencedConversationId} (${context.channel})`,
    context.email ? `- Email: ${context.email}` : null,
    context.phoneE164 ? `- Phone: ${context.phoneE164}` : null,
    context.summary ? `- Request summary: ${context.summary}` : null,
    `- Customer preferred language: ${languageLabel(context.preferredLanguage)} (${context.preferredLanguage})`,
    "",
    "When they ask for the customer's email or phone, share the Email/Phone lines above.",
    "When they ask to join or forward the email chain, use share_email_thread_with_provider.",
    "When they say \"email them back\" or \"the one above\" right after this notify, they mean THIS person.",
    "If they name a different customer later, conversation focus switches to that person.",
    "Bare pronouns (her, him, them) follow conversation focus, NOT this block if focus changed.",
    "Use relay_to_customer with an explicit name when switching customers. Do NOT use lookup_customer for brand-new Village-only leads.",
    "Do NOT ask which customer or which day if the summary already names them or the date.",
  ].filter((line): line is string => line !== null);

  return lines.join("\n");
}
