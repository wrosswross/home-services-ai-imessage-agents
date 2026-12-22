// The languages the product is offered in.
export const locales = ["en", "es", "ru"] as const;

export type Locale = (typeof locales)[number];

export const defaultLocale: Locale = "en";
