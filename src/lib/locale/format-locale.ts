import { localeTagForLanguage, type SupportedLanguage } from "@/lib/locale/types";

type DateFormatStyle = Intl.DateTimeFormatOptions;

export function formatDateForLanguage(
  date: Date,
  language: SupportedLanguage,
  options: DateFormatStyle,
): string {
  return date.toLocaleDateString(localeTagForLanguage(language), options);
}

export function formatTimeForLanguage(
  date: Date,
  language: SupportedLanguage,
  options: DateFormatStyle,
): string {
  return date.toLocaleTimeString(localeTagForLanguage(language), options);
}

export function formatDateTimeForLanguage(
  date: Date,
  language: SupportedLanguage,
  options: DateFormatStyle,
): string {
  return date.toLocaleString(localeTagForLanguage(language), options);
}
