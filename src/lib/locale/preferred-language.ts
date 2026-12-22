import { loadCollectedFacts, mergeCollectedFacts } from "@/lib/calendar/calendar-facts";
import { detectLanguageFromText } from "@/lib/locale/detect-language";
import {
  PREFERRED_LANGUAGE_FACT_KEY,
  parseSupportedLanguage,
  type SupportedLanguage,
} from "@/lib/locale/types";
import { prisma } from "@/lib/prisma";

/** Explicit provider_preferences setting, else detected on provider_dm, else English. */
export async function loadProviderPreferredLanguage(
  tenantId: string,
  providerConversationId?: string,
): Promise<SupportedLanguage> {
  const prefs = await prisma.providerPreferences.findUnique({
    where: { tenantId },
    select: { preferredLanguage: true },
  });
  const explicit = parseSupportedLanguage(prefs?.preferredLanguage);
  if (explicit) return explicit;

  if (providerConversationId) {
    const facts = await loadCollectedFacts(providerConversationId);
    const detected = parseSupportedLanguage(facts[PREFERRED_LANGUAGE_FACT_KEY]);
    if (detected) return detected;
  }

  return "en";
}

/** Customer language from their homeowner_dm conversation facts. */
export async function loadCustomerPreferredLanguage(
  tenantId: string,
  customerActorId: string,
  referencedConversationId?: string | null,
): Promise<SupportedLanguage> {
  if (referencedConversationId) {
    const facts = await loadCollectedFacts(referencedConversationId);
    const fromThread = parseSupportedLanguage(facts[PREFERRED_LANGUAGE_FACT_KEY]);
    if (fromThread) return fromThread;
  }

  const conv = await prisma.conversation.findFirst({
    where: {
      tenantId,
      mode: "homeowner_dm",
      active: true,
      participants: { some: { actorId: customerActorId, removedAt: null } },
    },
    orderBy: { lastInboundAt: "desc" },
    select: { id: true },
  });

  if (!conv) return "en";

  const facts = await loadCollectedFacts(conv.id);
  return parseSupportedLanguage(facts[PREFERRED_LANGUAGE_FACT_KEY]) ?? "en";
}

/** Persist detected language on a conversation unless an explicit preference blocks it. */
export async function refreshDetectedConversationLanguage(
  conversationId: string,
  messageText: string,
  opts?: { tenantId?: string; mode?: "provider_dm" | "homeowner_dm" },
): Promise<SupportedLanguage | null> {
  const detected = detectLanguageFromText(messageText);
  if (!detected) return null;

  if (opts?.mode === "provider_dm" && opts.tenantId) {
    const prefs = await prisma.providerPreferences.findUnique({
      where: { tenantId: opts.tenantId },
      select: { preferredLanguage: true },
    });
    if (parseSupportedLanguage(prefs?.preferredLanguage)) {
      return null;
    }
  }

  await mergeCollectedFacts(conversationId, {
    [PREFERRED_LANGUAGE_FACT_KEY]: detected,
  });

  return detected;
}

export async function setProviderPreferredLanguage(
  tenantId: string,
  language: SupportedLanguage,
): Promise<void> {
  await prisma.providerPreferences.upsert({
    where: { tenantId },
    create: { tenantId, preferredLanguage: language },
    update: { preferredLanguage: language },
  });
}

/**
 * Quotes and invoices are written in English no matter what language the
 * provider or the customer speaks. Only an explicit provider request for
 * another language on that document overrides it.
 */
export const DOCUMENT_LANGUAGE_RULE =
  "Quotes and invoices are ALWAYS written in English by default: every line item name, unit label, and note. " +
  "This holds when the provider writes to you in another language and when the customer speaks another language. " +
  "Translate the provider's wording into plain English trade terms before calling draft_quote or draft_invoice " +
  "(e.g. \"corte, orillado y soplado\" becomes \"Mowing, edging, and blowing\"). " +
  "Keep customer names, addresses, and prices exactly as given. " +
  "Do not ask which language to use. " +
  "Write the document in another language only when the provider explicitly asks for that on this document " +
  "(e.g. \"mándala en español\"), and go back to English for the next one. " +
  "When the provider's language is not English, tell them in their language that the document is in English and what each line says.";

/** Schema hints for the document-writing tools, so the rule sits next to the field. */
export const LINE_ITEM_NAME_DESCRIPTION =
  "Line item name as it prints on the document. Write it in English even when the provider described the work " +
  "in another language, unless the provider explicitly asked for this document in another language.";
export const DOCUMENT_NOTES_DESCRIPTION =
  "Customer-visible note on the document. English unless the provider explicitly asked for another language.";

export function buildProviderLanguagePromptBlock(language: SupportedLanguage): string {
  if (language === "en") {
    return "## Language\nReply to the provider in English.";
  }

  const label = language === "es" ? "Spanish" : "Ukrainian";
  return (
    `## Language\n` +
    `Provider preferred language: ${label} (${language}). ` +
    `All SMS and delegate replies to the provider MUST be in ${label}. ` +
    `Paraphrase English tool output into ${label} before sending. ` +
    `Customer-facing relay text must use the customer's preferred language (see active customer thread). ` +
    `The ${label} rule covers your replies only. Quotes and invoices stay in English ` +
    `(see "Document language: English by default"): translate the provider's ${label} wording into English ` +
    `line items, then tell the provider in ${label} what each line says.`
  );
}

export function buildCustomerLanguagePromptBlock(language: SupportedLanguage): string {
  if (language === "en") {
    return "## Language\nReply to the homeowner in English unless they write in another language.";
  }

  const label = language === "es" ? "Spanish" : "Ukrainian";
  return (
    `## Language\n` +
    `Customer preferred language: ${label} (${language}). ` +
    `Reply in ${label} with warm, natural phrasing. ` +
    `Use standard capitalization for ${label}.`
  );
}
