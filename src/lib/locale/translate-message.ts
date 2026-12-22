import { callClaude, CLAUDE_HAIKU } from "@/lib/claude";
import type { Ctx } from "@/lib/resolver";
import { LANGUAGE_LABELS, type SupportedLanguage } from "@/lib/locale/types";

const TARGET_LABEL: Record<SupportedLanguage, string> = {
  en: "English",
  es: "Spanish",
  uk: "Ukrainian",
};

type TranslateOpts = {
  text: string;
  targetLanguage: SupportedLanguage;
  ctx: Ctx;
  purpose: "customer_relay" | "provider_notify" | "schedule_change";
  sourceHint?: SupportedLanguage;
};

/** Translate outbound copy when target language differs from the source text. */
export async function translateOutboundMessage(opts: TranslateOpts): Promise<string> {
  const { text, targetLanguage, ctx, sourceHint = "en" } = opts;
  const trimmed = text.trim();
  if (!trimmed || targetLanguage === sourceHint) return trimmed;

  const targetLabel = TARGET_LABEL[targetLanguage];

  const result = await callClaude({
    model: CLAUDE_HAIKU,
    system:
      `You translate short home-services messages. Output ONLY the translated text in ${targetLabel}. ` +
      "Keep names, phone numbers, addresses, prices, and times unchanged. " +
      "No quotes, no preamble, no em-dashes.",
    messages: [
      {
        role: "user",
        content: trimmed,
      },
    ],
    ctx,
    purpose: "classifier",
    maxTokens: 680,
  });

  const translated = result.content?.trim();
  return translated && translated.length > 0 ? translated : trimmed;
}

export function languageLabel(language: SupportedLanguage): string {
  return LANGUAGE_LABELS[language];
}
