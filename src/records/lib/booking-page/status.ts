import { prisma } from "@/records/lib/prisma";
import { ACTIVATION_READY_SERVICE_WHERE } from "@/records/lib/onboarding/activation-readiness";
import { getSiteUrl } from "@/records/lib/site-url";

// "What's missing from my booking page?" One answer for Claude and Vinny:
// the six things an owner sets up, which are empty, and a short note on each.

export const BOOKING_PAGE_ITEMS = [
  "logo",
  "services",
  "area",
  "hours",
  "headline",
  "description",
] as const;

export type BookingPageItem = (typeof BOOKING_PAGE_ITEMS)[number];

export type BookingPageItemStatus = {
  item: BookingPageItem;
  label: string;
  done: boolean;
  /** Plain-words state, e.g. "3 services with prices" or "not set". */
  detail: string;
};

export type BookingPageStatus = {
  bookingPageUrl: string | null;
  published: boolean;
  items: BookingPageItemStatus[];
  missing: BookingPageItem[];
};

const LABELS: Record<BookingPageItem, string> = {
  logo: "Logo",
  services: "Services and prices",
  area: "Service area",
  hours: "Hours",
  headline: "Headline",
  description: "Description",
};

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
const filled = (v: string | null | undefined) => Boolean(v?.trim());

export async function getBookingPageStatus(
  providerProfileId: string,
): Promise<BookingPageStatus | null> {
  const profile = await prisma.providerProfile.findUnique({
    where: { id: providerProfileId },
    select: {
      slug: true,
      storefrontEnabled: true,
      profilePhotoUrl: true,
      storefrontHeadline: true,
      storefrontDescription: true,
      bio: true,
      neighborhood: true,
      serviceAreaZips: true,
      serviceLocations: { select: { label: true }, orderBy: { sortOrder: "asc" } },
      _count: {
        select: {
          availability: { where: { isActive: true } },
          providerServices: {
            where: { isActive: true, deletedAt: null, ...ACTIVATION_READY_SERVICE_WHERE },
          },
        },
      },
    },
  });
  if (!profile) return null;

  const unpriced = await prisma.providerService.count({
    where: {
      providerProfileId,
      isActive: true,
      deletedAt: null,
      NOT: ACTIVATION_READY_SERVICE_WHERE,
    },
  });

  const priced = profile._count.providerServices;
  const towns = profile.serviceLocations.map((l) => l.label);
  const zips = profile.serviceAreaZips;

  const status: Record<BookingPageItem, { done: boolean; detail: string }> = {
    logo: {
      done: filled(profile.profilePhotoUrl),
      detail: filled(profile.profilePhotoUrl) ? "set" : "not set",
    },
    services: {
      done: priced > 0,
      detail:
        priced > 0
          ? `${plural(priced, "service")} with prices${unpriced > 0 ? `, ${unpriced} still need a price` : ""}`
          : unpriced > 0
            ? `${plural(unpriced, "service")} with no price yet`
            : "no services yet",
    },
    // The page lists towns and ZIPs. The area label alone does not show on it.
    area: {
      done: towns.length > 0 || zips.length > 0,
      detail:
        towns.length > 0 || zips.length > 0
          ? [towns.join(", "), zips.length ? `ZIPs ${zips.join(", ")}` : ""]
              .filter(Boolean)
              .join("; ")
          : filled(profile.neighborhood)
            ? `"${profile.neighborhood!.trim()}" is saved but no towns or ZIPs show on the page`
            : "not set",
    },
    hours: {
      done: profile._count.availability > 0,
      detail: profile._count.availability > 0 ? "weekly hours set" : "not set",
    },
    headline: {
      done: filled(profile.storefrontHeadline),
      detail: filled(profile.storefrontHeadline)
        ? `"${profile.storefrontHeadline!.trim()}"`
        : "not set",
    },
    description: {
      done: filled(profile.storefrontDescription),
      detail: filled(profile.storefrontDescription)
        ? "set"
        : filled(profile.bio)
          ? "not set (the page shows the short bio for now)"
          : "not set",
    },
  };

  const items = BOOKING_PAGE_ITEMS.map((item) => ({ item, label: LABELS[item], ...status[item] }));
  return {
    bookingPageUrl: profile.slug ? `${getSiteUrl().replace(/\/+$/, "")}/s/${profile.slug}` : null,
    published: profile.storefrontEnabled,
    items,
    missing: items.filter((i) => !i.done).map((i) => i.item),
  };
}
