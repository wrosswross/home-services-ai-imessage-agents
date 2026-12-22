import { prisma } from "@/records/lib/prisma";
import { providerReviewWhere } from "@/records/lib/provider/review-where";
import { formatReviewAttribution } from "@/records/lib/storefront/review-attribution";
import { isActiveBlocker } from "@/records/lib/booking/holds";
import { loadSlotConflictRows } from "@/records/lib/jobs/job-days";
import { portfolioVideoPublicUrl } from "@/records/lib/portfolio/public-url";
import { MIN_BOOKING_LEAD_HOURS } from "@/records/lib/validations/booking";

export type PublicLicense = {
  id: string;
  fileUrl: string;
  fileName: string;
  mimeType: string;
  status: string;
};

export async function getPublicLicenses(providerProfileId: string): Promise<PublicLicense[]> {
  const docs = await prisma.providerDocument.findMany({
    where: { providerProfileId, documentType: "license" },
    orderBy: { uploadedAt: "desc" },
    select: {
      id: true,
      fileUrl: true,
      fileName: true,
      mimeType: true,
      status: true,
    },
  });
  return docs;
}

export type PublicAvailabilitySlot = {
  from: string;
  to: string;
  isBooked: boolean;
  /** Start is before now + MIN_BOOKING_LEAD_HOURS (UI greys out; not dropped). */
  isPast: boolean;
};

export type PublicAvailabilityDay = {
  date: string;
  slots: PublicAvailabilitySlot[];
};

function toHHMM(date: Date): string {
  return date.toISOString().slice(11, 16);
}

export function hhmmToMinutes(hhmm: string): number {
  const [h, m] = hhmm.split(":");
  return Number(h) * 60 + Number(m);
}

function addDays(date: Date, n: number): Date {
  const next = new Date(date);
  next.setUTCDate(next.getUTCDate() + n);
  return next;
}

export function parseMonth(month: string | null): { start: Date; days: number } | null {
  if (!month || !/^\d{4}-\d{2}$/.test(month)) return null;
  const [yearRaw, monthRaw] = month.split("-");
  const year = Number(yearRaw);
  const monthIndex = Number(monthRaw) - 1;
  if (monthIndex < 0 || monthIndex > 11) return null;
  const start = new Date(Date.UTC(year, monthIndex, 1));
  const next = new Date(Date.UTC(year, monthIndex + 1, 1));
  const days = Math.round((next.getTime() - start.getTime()) / 86_400_000);
  return { start, days };
}

export async function getPublicAvailability(
  providerProfileId: string,
  parsedMonth: { start: Date; days: number },
  options?: { now?: Date },
): Promise<PublicAvailabilityDay[]> {
  const end = addDays(parsedMonth.start, parsedMonth.days);
  const nowMs = (options?.now ?? new Date()).getTime();
  const minBookableMs = nowMs + MIN_BOOKING_LEAD_HOURS * 60 * 60 * 1000;

  const [weekly, overrides, conflictRows] = await Promise.all([
    prisma.availability.findMany({
      where: { providerProfileId, isActive: true },
      orderBy: [{ dayOfWeek: "asc" }, { startTime: "asc" }],
    }),
    prisma.availabilityOverride.findMany({
      where: {
        providerProfileId,
        date: { gte: parsedMonth.start, lt: end },
      },
    }),
    loadSlotConflictRows(prisma, providerProfileId, parsedMonth.start, end),
  ]);

  const overrideByDate = new Map(overrides.map((o) => [o.date.toISOString().slice(0, 10), o]));

  // An unconfirmed `requested` hold whose TTL has lapsed must not keep
  // marking a window as booked (see src/lib/booking/holds.ts).
  // JobDay rows so a multi-day job blocks every day it occupies.
  const bookedRanges = conflictRows
    .filter((b) => isActiveBlocker(b))
    .map((b) => {
      const start = b.scheduledAt.getTime();
      return { start, end: start + (b.estimatedDurationMin ?? 60) * 60_000 };
    });

  function windowsFor(date: Date, from: string, to: string): PublicAvailabilitySlot[] {
    const fromMin = hhmmToMinutes(from);
    const toMin = hhmmToMinutes(to);
    const dayBase = Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate());
    const result: PublicAvailabilitySlot[] = [];
    for (let t = fromMin; t + 60 <= toMin; t += 60) {
      const winStart = dayBase + t * 60_000;
      const winEnd = dayBase + (t + 60) * 60_000;
      const isBooked = bookedRanges.some((r) => r.start < winEnd && r.end > winStart);
      // Wall-clock UTC convention matches how storefront posts scheduledAt (`…T${hhmm}:00Z`).
      const isPast = winStart < minBookableMs;
      result.push({
        from: minutesToHHMM(t),
        to: minutesToHHMM(t + 60),
        isBooked,
        isPast,
      });
    }
    return result;
  }

  const days: PublicAvailabilityDay[] = [];
  for (let i = 0; i < parsedMonth.days; i++) {
    const day = addDays(parsedMonth.start, i);
    const dateStr = day.toISOString().slice(0, 10);

    const dayDateRows = weekly.filter(
      (w) => w.date && w.date.toISOString().slice(0, 10) === dateStr,
    );
    if (dayDateRows.length > 0) {
      days.push({
        date: dateStr,
        slots: dayDateRows.flatMap((w) => windowsFor(day, toHHMM(w.startTime), toHHMM(w.endTime))),
      });
      continue;
    }

    const override = overrideByDate.get(dateStr);

    if (override?.isBlocked) {
      days.push({ date: dateStr, slots: [] });
      continue;
    }

    if (override?.startTime && override?.endTime) {
      days.push({
        date: dateStr,
        slots: windowsFor(day, toHHMM(override.startTime), toHHMM(override.endTime)),
      });
      continue;
    }

    const dayWeekly = weekly.filter((w) => !w.date && w.dayOfWeek === day.getUTCDay());
    days.push({
      date: dateStr,
      slots: dayWeekly.flatMap((w) => windowsFor(day, toHHMM(w.startTime), toHHMM(w.endTime))),
    });
  }

  return days;
}

function minutesToHHMM(mins: number): string {
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
}

export type PublicPortfolioProject = {
  id: string;
  name: string;
  description: string | null;
  mediaKind: "before_after" | "clip";
  beforePhotoUrl: string | null;
  afterPhotoUrl: string | null;
  videoFileKey: string | null;
  posterFileKey: string | null;
  videoUrl: string | null;
  posterUrl: string | null;
  durationSeconds: number | null;
  categoryName: string | null;
  categorySlug: string | null;
};

export async function getPublicPortfolio(
  providerProfileId: string,
): Promise<PublicPortfolioProject[]> {
  const projects = await prisma.portfolioProject.findMany({
    where: { providerProfileId, isActive: true, isPublic: true },
    include: {
      serviceCategory: { select: { name: true, slug: true } },
      providerService: { select: { name: true } },
    },
    orderBy: { sortOrder: "asc" },
  });
  return projects.map((p) => ({
    id: p.id,
    name: p.name,
    description: p.description,
    mediaKind: (p.mediaKind === "clip" ? "clip" : "before_after") as "before_after" | "clip",
    beforePhotoUrl: p.beforePhotoUrl,
    afterPhotoUrl: p.afterPhotoUrl,
    videoFileKey: p.videoFileKey,
    posterFileKey: p.posterFileKey,
    videoUrl: portfolioVideoPublicUrl(p.videoFileKey),
    posterUrl: portfolioVideoPublicUrl(p.posterFileKey),
    durationSeconds: p.durationSeconds,
    // Prefer the provider's own service name when tagged from their menu.
    categoryName: p.providerService?.name ?? p.serviceCategory?.name ?? null,
    categorySlug: p.serviceCategory?.slug ?? null,
  }));
}

export type PublicReview = {
  id: string;
  source: "village" | "google";
  customerName: string;
  rating: number;
  body: string | null;
  /** Provider's custom offering name when the review is linked to a booking with one. */
  serviceName: string | null;
  createdAt: string;
};

export async function getPublicReviews(
  providerProfileId: string,
  providerUserId?: string | null,
): Promise<PublicReview[]> {
  const resolvedUserId =
    providerUserId === undefined
      ? ((
          await prisma.providerProfile.findUnique({
            where: { id: providerProfileId },
            select: { userId: true },
          })
        )?.userId ?? null)
      : providerUserId;

  const [village, google] = await Promise.all([
    prisma.review.findMany({
      where: providerReviewWhere({ providerProfileId, providerUserId: resolvedUserId }),
      include: {
        reviewerUser: { select: { firstName: true, lastName: true } },
        booking: {
          select: {
            providerService: { select: { name: true } },
          },
        },
      },
      orderBy: { createdAt: "desc" },
    }),
    prisma.googleReview.findMany({
      where: { providerProfileId, isHiddenByProvider: false },
      orderBy: { publishedAt: "desc" },
    }),
  ]);

  const items: PublicReview[] = [
    ...village.map((r) => ({
      id: r.id,
      source: "village" as const,
      customerName: formatReviewAttribution(
        r.reviewerUser
          ? `${r.reviewerUser.firstName ?? ""} ${r.reviewerUser.lastName ?? ""}`.trim()
          : (r.customerName ?? "").trim(),
      ),
      rating: r.rating,
      body: r.comment,
      serviceName: r.booking?.providerService?.name?.trim() || null,
      createdAt: r.createdAt.toISOString(),
    })),
    ...google.map((g) => ({
      id: g.id,
      source: "google" as const,
      customerName: formatReviewAttribution(g.authorName),
      rating: g.rating,
      body: g.text,
      serviceName: null,
      createdAt: g.publishedAt.toISOString(),
    })),
  ].sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));

  return items;
}

export async function getHasInsuranceOnFile(providerProfileId: string): Promise<boolean> {
  const count = await prisma.providerDocument.count({
    where: { providerProfileId, documentType: "insurance" },
  });
  return count > 0;
}

export type PublicServiceLocation = {
  label: string;
  zip: string | null;
  /** True when the town has coordinates, so it can be drawn on the area map. */
  mappable?: boolean;
};

export async function getPublicServiceLocations(
  providerProfileId: string,
): Promise<PublicServiceLocation[]> {
  const rows = await prisma.providerServiceLocation.findMany({
    where: { providerProfileId },
    orderBy: { sortOrder: "asc" },
    select: { label: true, zip: true, latitude: true, longitude: true },
  });
  return rows.map((row) => ({
    label: row.label,
    zip: row.zip,
    mappable: row.latitude != null && row.longitude != null,
  }));
}

export type PublicFaq = {
  question: string;
  answer: string;
};

export async function getPublicFaqs(providerProfileId: string): Promise<PublicFaq[]> {
  const rows = await prisma.storefrontFaq.findMany({
    where: { providerProfileId, isActive: true },
    orderBy: { sortOrder: "asc" },
    select: { question: true, answer: true },
  });
  return rows;
}

export type PublicInstagramPost = {
  id: string;
  permalink: string;
  thumbnailUrl: string;
  caption: string | null;
  mediaType: string | null;
};

export async function getPublicInstagramPosts(
  providerProfileId: string,
): Promise<PublicInstagramPost[]> {
  const rows = await prisma.storefrontInstagramPost.findMany({
    where: { providerProfileId },
    orderBy: { sortOrder: "asc" },
    select: {
      id: true,
      permalink: true,
      thumbnailUrl: true,
      caption: true,
      mediaType: true,
    },
  });
  return rows;
}

export type PublicSocialProof = {
  platform: string;
  profileUrl: string | null;
  ratingValue: number | null;
  ratingLabel: string | null;
  embedHtml: string | null;
};

export async function getPublicSocialProofs(
  providerProfileId: string,
): Promise<PublicSocialProof[]> {
  const rows = await prisma.storefrontSocialProof.findMany({
    where: { providerProfileId },
    orderBy: { sortOrder: "asc" },
    select: {
      platform: true,
      profileUrl: true,
      ratingValue: true,
      ratingLabel: true,
      embedHtml: true,
    },
  });
  return rows.map((r) => ({
    platform: r.platform,
    profileUrl: r.profileUrl,
    ratingValue: r.ratingValue != null ? Number(r.ratingValue) : null,
    ratingLabel: r.ratingLabel,
    embedHtml: r.embedHtml,
  }));
}

/**
 * Merge stored social proofs with an optional Google rating chip, and clear
 * Instagram embed HTML when a native feed is already rendered above.
 */
export function mergeSocialProofsForDisplay(
  socialProofs: PublicSocialProof[],
  options: {
    googleRatingAvg: number | null;
    googleRatingCount: number | null;
    hasInstagramFeed: boolean;
  },
): PublicSocialProof[] {
  const merged: PublicSocialProof[] = [
    ...socialProofs,
    ...(options.googleRatingAvg != null && options.googleRatingCount
      ? [
          {
            platform: "google",
            profileUrl: null,
            ratingValue: options.googleRatingAvg,
            ratingLabel: `${options.googleRatingCount} reviews`,
            embedHtml: null,
          },
        ]
      : []),
  ];

  if (!options.hasInstagramFeed) return merged;

  return merged.map((proof) =>
    proof.platform.toLowerCase() === "instagram" ? { ...proof, embedHtml: null } : proof,
  );
}

export function instagramProfileUrlFromProofs(socialProofs: PublicSocialProof[]): string | null {
  return (
    socialProofs.find((proof) => proof.platform.toLowerCase() === "instagram")?.profileUrl ?? null
  );
}

export function isMinorStorefrontPublishable(input: {
  isMinor: boolean;
  isPubliclyVisible: boolean;
  parentLinkStatus: string | null | undefined;
}): boolean {
  if (!input.isMinor) return true;
  return input.isPubliclyVisible === true && input.parentLinkStatus === "approved";
}

export async function resolvePublicProvider(
  slug: string,
): Promise<{ id: string; slug: string } | null> {
  const profile = await prisma.providerProfile.findFirst({
    where: { slug, storefrontEnabled: true },
    select: {
      id: true,
      slug: true,
      isPubliclyVisible: true,
      user: {
        select: {
          isMinor: true,
          parentLinkAsMinor: { select: { status: true } },
        },
      },
    },
  });
  if (!profile || !profile.slug) return null;
  if (
    !isMinorStorefrontPublishable({
      isMinor: profile.user?.isMinor ?? false,
      isPubliclyVisible: profile.isPubliclyVisible ?? false,
      parentLinkStatus: profile.user?.parentLinkAsMinor?.status ?? null,
    })
  ) {
    return null;
  }
  return { id: profile.id, slug: profile.slug };
}
