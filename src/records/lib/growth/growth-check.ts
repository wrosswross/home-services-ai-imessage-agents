import { prisma } from "@/records/lib/prisma";
import { ACTIVATION_READY_SERVICE_WHERE } from "@/records/lib/onboarding/activation-readiness";
import { providerReviewWhere } from "@/records/lib/provider/review-where";
import { findPublishedQuoteQuizPath } from "@/records/lib/quote-quiz/server";
import { PUBLIC_STOREFRONT_HOST, publicStorefrontUrl } from "@/records/lib/share-link";
import { sumStorefrontPageViews } from "@/records/lib/storefront/pageviews";
import { isMinorStorefrontPublishable } from "@/records/lib/storefront/public-data";
import { bookingPageQrImageUrl } from "@/records/lib/storefront/qr-code";
import { countFinishedJobsNeverAsked, loadLapsedCustomers } from "@/records/lib/growth/growth-sql";
import {
  GROWTH_JOB_STATUSES,
  GROWTH_LAPSE_DAYS,
  GROWTH_REVIEW_WINDOW_DAYS,
  GROWTH_VIEWS_WINDOW_DAYS,
  rankGrowthMoves,
  type GrowthMove,
  type GrowthProfileGap,
  type GrowthSignals,
} from "@/records/lib/growth/growth-moves";

const DAY_MS = 24 * 60 * 60 * 1000;
export type GrowthCheck = {
  businessName: string;
  signals: GrowthSignals;
  moves: GrowthMove[];
  bookingPage: { url: string; qrImageUrl: string; qrSvgUrl: string } | null;
  instantQuoteUrl: string | null;
  referralCreditCents: number;
  /** First names of up to five lapsed customers, newest first, so a reply can be concrete. */
  lapsedCustomerNames: string[];
};

/** Everything the growth answer needs, scoped to one provider. */
export async function loadGrowthCheck(
  providerProfileId: string,
  now: Date = new Date(),
): Promise<GrowthCheck | null> {
  const profile = await prisma.providerProfile.findUnique({
    where: { id: providerProfileId },
    select: {
      id: true,
      userId: true,
      businessName: true,
      slug: true,
      storefrontEnabled: true,
      isPubliclyVisible: true,
      profilePhotoUrl: true,
      storefrontHeadline: true,
      storefrontDescription: true,
      serviceAreaZips: true,
      referralEnabled: true,
      referralCreditCents: true,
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
  if (!profile) return null;

  const viewsStart = new Date(now.getTime() - GROWTH_VIEWS_WINDOW_DAYS * DAY_MS);
  const reviewStart = new Date(now.getTime() - GROWTH_REVIEW_WINDOW_DAYS * DAY_MS);
  const lapseCutoff = new Date(now.getTime() - GROWTH_LAPSE_DAYS * DAY_MS);

  const live = Boolean(
    profile.slug &&
    profile.storefrontEnabled &&
    isMinorStorefrontPublishable({
      isMinor: profile.user?.isMinor ?? false,
      isPubliclyVisible: profile.isPubliclyVisible ?? false,
      parentLinkStatus: profile.user?.parentLinkAsMinor?.status ?? null,
    }),
  );

  const reviewWhere = providerReviewWhere({ providerProfileId, providerUserId: profile.userId });

  const [
    pageViews30d,
    newBookings30d,
    newLeads30d,
    reviewRequestsSent90d,
    reviewRequestsAnswered90d,
    villageReviews90d,
    googleReviews90d,
    villageReviewsTotal,
    googleReviewsTotal,
    completedJobsWithoutReviewRequest90d,
    pricedServiceCount,
    hoursCount,
    serviceLocationCount,
    workPhotoCount,
    quizPath,
    lapsed,
  ] = await Promise.all([
    sumStorefrontPageViews({ providerProfileId, start: viewsStart, end: now }),
    prisma.booking.count({
      where: {
        providerProfileId,
        createdAt: { gte: viewsStart },
        status: { in: [...GROWTH_JOB_STATUSES] },
      },
    }),
    prisma.lead.count({
      where: { sourceProviderId: providerProfileId, createdAt: { gte: viewsStart } },
    }),
    // Village review links only: an external (Google/Yelp) ask is recorded
    // for dedupe but can never be answered here. Matches the messaging side.
    prisma.reviewRequest.count({
      where: { providerProfileId, sentAt: { gte: reviewStart }, status: { not: "external" } },
    }),
    prisma.reviewRequest.count({
      where: { providerProfileId, sentAt: { gte: reviewStart }, status: "responded" },
    }),
    prisma.review.count({ where: { ...reviewWhere, createdAt: { gte: reviewStart } } }),
    prisma.googleReview.count({
      where: { providerProfileId, isHiddenByProvider: false, publishedAt: { gte: reviewStart } },
    }),
    prisma.review.count({ where: reviewWhere }),
    prisma.googleReview.count({ where: { providerProfileId, isHiddenByProvider: false } }),
    countFinishedJobsNeverAsked(providerProfileId, reviewStart, now),
    prisma.providerService.count({
      where: {
        providerProfileId,
        isActive: true,
        deletedAt: null,
        basePriceCents: { gt: 0 },
        ...ACTIVATION_READY_SERVICE_WHERE,
      },
    }),
    prisma.availability.count({ where: { providerProfileId, isActive: true } }),
    prisma.providerServiceLocation.count({ where: { providerProfileId } }),
    prisma.portfolioProject.count({
      where: {
        providerProfileId,
        isActive: true,
        isPublic: true,
        mediaKind: "before_after",
        OR: [{ beforePhotoUrl: { not: "" } }, { afterPhotoUrl: { not: "" } }],
      },
    }),
    findPublishedQuoteQuizPath(providerProfileId),
    loadLapsedCustomers(providerProfileId, lapseCutoff),
  ]);

  const profileGaps: GrowthProfileGap[] = [];
  if (!profile.profilePhotoUrl?.trim()) profileGaps.push("logo");
  if (pricedServiceCount === 0) profileGaps.push("services_with_prices");
  if (hoursCount === 0) profileGaps.push("hours");
  if (serviceLocationCount === 0 && profile.serviceAreaZips.length === 0) {
    profileGaps.push("service_area");
  }
  if (!profile.storefrontHeadline?.trim()) profileGaps.push("headline");
  if (!profile.storefrontDescription?.trim()) profileGaps.push("description");
  if (workPhotoCount === 0) profileGaps.push("work_photos");

  const signals: GrowthSignals = {
    bookingPageLive: live,
    pageViews30d,
    newBookings30d,
    newLeads30d,
    reviewRequestsSent90d,
    reviewRequestsAnswered90d,
    reviewsReceived90d: villageReviews90d + googleReviews90d,
    totalReviews: villageReviewsTotal + googleReviewsTotal,
    completedJobsWithoutReviewRequest90d,
    lapsedCustomers: lapsed.count,
    profileGaps,
    instantQuotePublished: quizPath != null,
    referralEnabled: profile.referralEnabled,
  };

  const businessName =
    profile.businessName?.trim() ||
    [profile.user?.firstName, profile.user?.lastName].filter(Boolean).join(" ") ||
    "Your business";

  return {
    businessName,
    signals,
    moves: rankGrowthMoves(signals),
    bookingPage:
      live && profile.slug
        ? {
            url: publicStorefrontUrl(profile.slug),
            qrImageUrl: bookingPageQrImageUrl(profile.slug, "png"),
            qrSvgUrl: bookingPageQrImageUrl(profile.slug, "svg"),
          }
        : null,
    instantQuoteUrl: quizPath ? `${PUBLIC_STOREFRONT_HOST}${quizPath}` : null,
    referralCreditCents: profile.referralCreditCents,
    lapsedCustomerNames: lapsed.firstNames,
  };
}
