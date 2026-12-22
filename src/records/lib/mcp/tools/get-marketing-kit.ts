import { prisma } from "@/records/lib/prisma";
import type { McpContext } from "@/records/lib/mcp/auth";
import { mcpError } from "@/records/lib/mcp/respond";
import { formatMoney } from "@/records/lib/format/money";
import { formatPhone } from "@/records/lib/format/phone";
import { inspectPrintImage, logoResolutionWarning } from "@/records/lib/growth/print-image";
import { priceRowParts, type PricingType } from "@/records/lib/services/pricing-type";
import { publicStorefrontUrl } from "@/records/lib/share-link";
import { resolvePhotoUrl } from "@/records/lib/storage/resolve-photo-url";
import {
  getPublicPortfolio,
  getPublicReviews,
  getPublicServiceLocations,
  isMinorStorefrontPublishable,
  type PublicReview,
} from "@/records/lib/storefront/public-data";
import { bookingPageQrImageUrl } from "@/records/lib/storefront/qr-code";
import { formatServiceAreaCities } from "@/records/lib/storefront/service-area-display";
import { PRINT_FACTS } from "@/records/lib/growth/print-facts";

const MAX_SERVICES = 8;
const MAX_PHOTO_PAIRS = 6;
/** Image previews sent back to Claude: the logo plus this many after photos. */
const PREVIEW_PHOTOS = 2;

export { PRINT_FACTS } from "@/records/lib/growth/print-facts";

function bestReviews(
  reviews: PublicReview[],
): Array<{ name: string; rating: number; text: string }> {
  return reviews
    .filter((r) => r.rating >= 4 && (r.body?.trim().length ?? 0) >= 20)
    .map((r) => ({ name: r.customerName, rating: r.rating, text: r.body!.trim() }))
    .sort((a, b) => {
      if (b.rating !== a.rating) return b.rating - a.rating;
      // Short enough to fit a postcard, long enough to say something.
      const fit = (t: string) => Math.abs(Math.min(t.length, 400) - 160);
      return fit(a.text) - fit(b.text);
    })
    .slice(0, 3);
}

export async function getMarketingKit(ctx: McpContext) {
  const profile = await prisma.providerProfile.findUnique({
    where: { id: ctx.providerProfileId },
    select: {
      id: true,
      userId: true,
      businessName: true,
      slug: true,
      storefrontEnabled: true,
      isPubliclyVisible: true,
      profilePhotoUrl: true,
      storefrontHeadline: true,
      externalPhone: true,
      showRatings: true,
      serviceAreaZips: true,
      serviceRadiusMiles: true,
      user: {
        select: {
          firstName: true,
          lastName: true,
          isMinor: true,
          parentLinkAsMinor: { select: { status: true } },
        },
      },
    },
  });
  if (!profile) {
    return mcpError(
      "Provider profile not found for this account. Sign in to Village and finish provider setup.",
    );
  }

  const live = Boolean(
    profile.slug &&
    profile.storefrontEnabled &&
    isMinorStorefrontPublishable({
      isMinor: profile.user?.isMinor ?? false,
      isPubliclyVisible: profile.isPubliclyVisible ?? false,
      parentLinkStatus: profile.user?.parentLinkAsMinor?.status ?? null,
    }),
  );
  if (!live || !profile.slug) {
    return mcpError(
      "The booking page is not live yet, so there is no link or QR code to print. Publish it in the Village app (Booking page), then try again.",
    );
  }

  const [services, packages, locations, reviews, portfolio, logoUrl, logoInfo] = await Promise.all([
    prisma.providerService.findMany({
      where: { providerProfileId: profile.id, isActive: true, deletedAt: null },
      orderBy: [{ sortOrder: "asc" }, { name: "asc" }],
      take: MAX_SERVICES,
      select: {
        name: true,
        description: true,
        pricingType: true,
        basePriceCents: true,
        unitLabel: true,
      },
    }),
    prisma.servicePackage.findMany({
      where: { providerProfileId: profile.id, isActive: true },
      orderBy: [{ sortOrder: "asc" }, { name: "asc" }],
      take: 3,
      select: { name: true, priceCents: true },
    }),
    getPublicServiceLocations(profile.id),
    profile.showRatings ? getPublicReviews(profile.id, profile.userId) : Promise.resolve([]),
    getPublicPortfolio(profile.id),
    resolvePhotoUrl(profile.profilePhotoUrl),
    inspectPrintImage(profile.profilePhotoUrl, { withPreview: true, ownerUserId: profile.userId }),
  ]);

  const pairs = portfolio
    .filter((p) => p.mediaKind === "before_after" && (p.beforePhotoUrl || p.afterPhotoUrl))
    .slice(0, MAX_PHOTO_PAIRS);
  const photos = await Promise.all(
    pairs.map(async (p) => ({
      title: p.name,
      service: p.categoryName,
      beforeUrl: await resolvePhotoUrl(p.beforePhotoUrl),
      afterUrl: await resolvePhotoUrl(p.afterPhotoUrl),
    })),
  );
  const previews = await Promise.all(
    pairs.slice(0, PREVIEW_PHOTOS).map((p) =>
      inspectPrintImage(p.afterPhotoUrl || p.beforePhotoUrl, {
        withPreview: true,
        ownerUserId: profile.userId,
      }),
    ),
  );

  const businessName =
    profile.businessName?.trim() ||
    [profile.user?.firstName, profile.user?.lastName].filter(Boolean).join(" ") ||
    "Your business";
  const lowResolutionWarning = logoResolutionWarning(logoInfo.width, logoInfo.height);
  const serviceArea =
    formatServiceAreaCities(locations, profile.serviceRadiusMiles) ??
    (profile.serviceAreaZips.length ? profile.serviceAreaZips.join(", ") : null);

  const quotable = bestReviews(reviews);

  const payload = {
    summary: `Print kit for ${businessName}: ${services.length} services, ${photos.length} before and after sets, ${quotable.length} reviews to quote.${lowResolutionWarning ? " Logo is low resolution, warn before printing." : ""}`,
    businessName,
    headline: profile.storefrontHeadline?.trim() || null,
    phone: profile.externalPhone ? formatPhone(profile.externalPhone) : null,
    bookingLink: publicStorefrontUrl(profile.slug),
    qrImageUrl: bookingPageQrImageUrl(profile.slug, "png"),
    qrSvgUrl: bookingPageQrImageUrl(profile.slug, "svg"),
    logo: logoUrl
      ? {
          url: logoUrl,
          widthPx: logoInfo.width,
          heightPx: logoInfo.height,
          lowResolutionWarning,
        }
      : null,
    services: services.map((s) => {
      const p = priceRowParts(s.basePriceCents, s.pricingType as PricingType, s.unitLabel, false);
      return {
        name: s.name,
        // A $0 base means "needs a quote"; print no price rather than "From $0".
        price: s.basePriceCents > 0 ? `${p.prefix}${p.amount}${p.suffix}` : null,
        description: s.description?.trim() || null,
      };
    }),
    packages: packages.map((p) => ({ name: p.name, price: formatMoney(p.priceCents) })),
    serviceArea,
    reviews: quotable,
    beforeAfterPhotos: photos,
    printFacts: PRINT_FACTS,
    imageNote:
      "Image URLs are signed links that stay valid for years. Previews attached here are small and for looking only; use the URLs for print.",
  };

  const images = [logoInfo.preview, ...previews.map((p) => p.preview)]
    .filter((p): p is NonNullable<typeof p> => p != null)
    .map((p) => ({ type: "image" as const, data: p.data, mimeType: p.mimeType }));

  return {
    content: [{ type: "text" as const, text: JSON.stringify(payload, null, 2) }, ...images],
  };
}
