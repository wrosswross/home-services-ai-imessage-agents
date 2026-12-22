// Canonical public storefront/booking host for the records side.
//
// The messaging side is a separate deployment from village.example.com, so we cannot
// import the records side's URL helpers. The host is configurable via env for
// staging/preview, but defaults to production. Any agent-facing booking link
// must be built through buildBookingUrl so the format stays in one place.

export const STOREFRONT_BASE_URL = (
  process.env.NEXT_PUBLIC_SITE_URL || "https://village.example.com"
).replace(/\/+$/, "");

/**
 * Build the homeowner-facing storefront/booking URL from a provider slug.
 * Returns null when the provider has no slug (no public page exists yet).
 *
 * The storefront page hosts the online booking flow in-page, so this single
 * URL is both the "storefront" and the "book online" link.
 */
export function buildBookingUrl(slug: string | null | undefined): string | null {
  return slug ? `${STOREFRONT_BASE_URL}/s/${slug}` : null;
}

/**
 * Public QR image for a live booking page, served by the records side at
 * /api/qr/s/{slug}.png (404 unless the page is live). Null without a slug.
 */
export function buildBookingPageQrUrl(
  slug: string | null | undefined,
  format: "png" | "svg" = "png",
): string | null {
  return slug ? `${STOREFRONT_BASE_URL}/api/qr/s/${encodeURIComponent(slug)}.${format}` : null;
}
