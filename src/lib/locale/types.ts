export type SupportedLanguage = "en" | "es" | "uk";

export const PREFERRED_LANGUAGE_FACT_KEY = "preferred_language";

export const SUPPORTED_LANGUAGES: SupportedLanguage[] = ["en", "es", "uk"];

/** BCP 47 tags for date/time formatting. */
export const LOCALE_TAGS: Record<SupportedLanguage, string> = {
  en: "en-US",
  es: "es-US",
  uk: "uk-UA",
};

export const LANGUAGE_LABELS: Record<SupportedLanguage, string> = {
  en: "English",
  es: "Spanish",
  uk: "Ukrainian",
};

/** Normalize stored values; legacy "ru" maps to Ukrainian. */
export function parseSupportedLanguage(value: unknown): SupportedLanguage | null {
  if (value === "en" || value === "es" || value === "uk") return value;
  if (value === "ru") return "uk";
  return null;
}

export function localeTagForLanguage(language: SupportedLanguage): string {
  return LOCALE_TAGS[language];
}
