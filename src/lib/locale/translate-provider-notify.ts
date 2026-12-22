import { buildProviderNotifyCtx } from "@/lib/locale/build-provider-notify-ctx";
import { loadProviderPreferredLanguage } from "@/lib/locale/preferred-language";
import { translateOutboundMessage } from "@/lib/locale/translate-message";
import type { SupportedLanguage } from "@/lib/locale/types";

/** Translate a provider-facing notify SMS/email line into their preferred language. */
export async function translateProviderNotifyMessage(
  tenantId: string,
  message: string,
  purpose: "provider_notify" | "schedule_change" = "provider_notify",
): Promise<{ text: string; language: SupportedLanguage }> {
  const language = await loadProviderPreferredLanguage(tenantId);
  if (language === "en") {
    return { text: message, language };
  }

  const ctx = await buildProviderNotifyCtx(tenantId);
  if (!ctx) {
    return { text: message, language };
  }

  const text = await translateOutboundMessage({
    text: message,
    targetLanguage: language,
    ctx,
    purpose,
    sourceHint: "en",
  });

  return { text, language };
}
