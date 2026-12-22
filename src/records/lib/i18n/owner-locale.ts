import { defaultLocale, locales, type Locale } from "@/records/lib/i18n/locales";

/**
 * An owner's app language is kept on their login (Supabase user_metadata),
 * not only in the URL. The session JWT carries user_metadata, so the
 * middleware can read it on every request without a database call, and it
 * follows the owner to any device they sign in on.
 */
export const OWNER_LOCALE_METADATA_KEY = "locale";

export function isAppLocale(value: unknown): value is Locale {
  return typeof value === "string" && (locales as readonly string[]).includes(value);
}

/** The saved language from a user's metadata, or null when none is saved. */
export function ownerLocaleFromMetadata(metadata: unknown): Locale | null {
  if (!metadata || typeof metadata !== "object") return null;
  const value = (metadata as Record<string, unknown>)[OWNER_LOCALE_METADATA_KEY];
  return isAppLocale(value) ? value : null;
}

/**
 * Where a signed-in owner on an English (unprefixed) app URL should go, given
 * their saved language. Null when no redirect is needed: no saved language,
 * English saved, or the URL already names a language.
 */
export function ownerLocaleRedirectPath(input: {
  /** The request path as sent, before any locale prefix is stripped. */
  requestPath: string;
  savedLocale: Locale | null;
}): string | null {
  const { requestPath, savedLocale } = input;
  if (!savedLocale || savedLocale === defaultLocale) return null;
  const hasPrefix = locales.some(
    (l) => requestPath === `/${l}` || requestPath.startsWith(`/${l}/`),
  );
  if (hasPrefix) return null;
  return requestPath === "/" ? `/${savedLocale}` : `/${savedLocale}${requestPath}`;
}

/** An app path in the given language (English paths carry no prefix). */
export function localizedAppPath(path: string, locale: Locale | null): string {
  if (!locale || locale === defaultLocale) return path;
  return path === "/" ? `/${locale}` : `/${locale}${path}`;
}
