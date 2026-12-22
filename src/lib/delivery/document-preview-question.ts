// The "Want any changes, or should I send it?" question that rides with a
// draft quote/invoice Link when the agent wrote no text of its own, in the
// provider's language. A Spanish-speaking owner got it in English twice.

import { logger } from "@/lib/logger";
import { localizeProviderCopy } from "@/lib/locale/localize-provider-copy";
import { loadProviderPreferredLanguage } from "@/lib/locale/preferred-language";
import type { Ctx } from "@/lib/resolver";

/** The send question in the provider's preferred language (English on failure). */
export async function documentPreviewQuestion(
  ctx: Pick<Ctx, "tenantId" | "conversationId" | "mode">,
): Promise<string> {
  try {
    // Detected language lives on the provider's own DM thread.
    const language = await loadProviderPreferredLanguage(
      ctx.tenantId,
      ctx.mode === "provider_dm" ? ctx.conversationId : undefined,
    );
    return localizeProviderCopy("document_preview_send_question", language);
  } catch (err) {
    logger.warn("document_preview_question.language_failed", {
      tenantId: ctx.tenantId,
      err: err instanceof Error ? err.message : String(err),
    });
    return localizeProviderCopy("document_preview_send_question", "en");
  }
}
