/** The languages the product is available in. See ADR 0025. */
export const locales = ["es", "en"] as const;

export type Locale = (typeof locales)[number];

/** The language a new account starts in when its token does not say. */
export const defaultLocale: Locale = "es";

export function isLocale(value: unknown): value is Locale {
  return locales.includes(value as Locale);
}

/**
 * A language tag such as `en`, `es-MX` or `EN_us` reduced to one of the product's languages,
 * or nothing when it is not one of them.
 */
export function localeOf(tag: unknown): Locale | undefined {
  if (typeof tag !== "string") return undefined;
  const language = tag.trim().toLowerCase().split(/[-_]/)[0];
  return isLocale(language) ? language : undefined;
}
