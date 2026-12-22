// The one line that ends the owner's new-lead text on the Free plan, saying
// where they stand on free agent replies this month. Kept on its own so the
// alert template can change without touching the counting rules.

import { localizeProviderCopy } from "@/lib/locale/localize-provider-copy";
import type { SupportedLanguage } from "@/lib/locale/types";

export type FreeReplyFooterInput = {
  /** Replies counted this month, including this lead when it was counted. */
  used: number;
  cap: number;
  /** True when this lead did not get the text-back because the month is full. */
  overCap: boolean;
  customerFirstName?: string | null;
  /** Lite, Pro and beta: no line. */
  unlimited?: boolean;
  language?: SupportedLanguage;
};

const UNNAMED_CUSTOMER: Record<SupportedLanguage, string> = {
  en: "them",
  es: "tu cliente",
  uk: "клієнту",
};

/** Footer line for the owner alert, or null when there is nothing to say. */
export function freeReplyFooter(input: FreeReplyFooterInput): string | null {
  if (input.unlimited) return null;
  const language = input.language ?? "en";

  if (input.overCap) {
    const name = input.customerFirstName?.trim() || UNNAMED_CUSTOMER[language];
    return localizeProviderCopy("free_reply_footer_over_cap", language, {
      cap: input.cap,
      name,
    });
  }
  if (input.used <= 0) return null;
  if (input.used >= input.cap) {
    return localizeProviderCopy("free_reply_footer_last", language);
  }
  return localizeProviderCopy("free_reply_footer_count", language, {
    used: input.used,
    cap: input.cap,
  });
}

/** First word of a customer name, or null for the "A homeowner" placeholder. */
export function customerFirstName(customerName: string): string | null {
  const trimmed = customerName.trim();
  if (!trimmed || /^a homeowner$/i.test(trimmed)) return null;
  return trimmed.split(/\s+/)[0] ?? null;
}
