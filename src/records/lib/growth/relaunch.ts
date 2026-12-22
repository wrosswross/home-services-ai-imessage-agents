import { prisma } from "@/records/lib/prisma";
import { LISTED_CUSTOMER_WHERE } from "@/records/lib/customers/lead-only";
import { formatMoney } from "@/records/lib/format/money";
import { providerInstantToWallClock } from "@/records/lib/calendar/wall-clock";
import { publicStorefrontUrl } from "@/records/lib/share-link";
import { isMinorStorefrontPublishable } from "@/records/lib/storefront/public-data";
import {
  loadSeasonCustomers,
  loadSeasonMonths,
  type SeasonCustomerRow,
  type SeasonMonthRow,
} from "@/records/lib/growth/relaunch-sql";

const DAY_MS = 24 * 60 * 60 * 1000;
/** Look back a full year so a seasonal business's last season is always inside it. */
export const RELAUNCH_WINDOW_DAYS = 365;
/** Start reaching out this long before the season, while people are still planning. */
export const RELAUNCH_LEAD_WEEKS = 6;
/** A month is part of the season once it has at least this share of the busiest month's jobs. */
const BUSY_MONTH_SHARE = 0.25;
export const RELAUNCH_LIST_MAX = 25;

const MONTHS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];

export type RelaunchCustomer = {
  id: string;
  firstName: string;
  visits: number;
  lastVisit: string | null;
  lastService: string | null;
  spent: string;
  monthsBooked: string[];
  canText: boolean;
};

export type SeasonRelaunch = {
  businessName: string;
  bookingPageUrl: string | null;
  lastSeason: {
    months: string[];
    busiestMonths: Array<{ month: string; jobs: number }>;
    jobs: number;
    customers: number;
    repeatCustomers: number;
  } | null;
  timing: {
    seasonStarts: string;
    reachOutFrom: string;
    weeksBefore: number;
  } | null;
  toReachOut: { count: number; customers: RelaunchCustomer[] };
  alreadyBooked: { count: number; firstNames: string[] };
  /** CRM contacts with no real job in the last 12 months (imports, old leads). */
  otherContacts: number;
};

const firstNameOf = (name: string) => name.split(/\s+/)[0] || "there";

/** "June 2026" from a stored wall-clock date. */
const monthYear = (d: Date) => `${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()}`;

/** "Tuesday, April 20, 2027" from a wall-clock date. */
const longDate = (d: Date) =>
  d.toLocaleDateString("en-US", {
    weekday: "long",
    month: "long",
    day: "numeric",
    year: "numeric",
    timeZone: "UTC",
  });

/**
 * Season months: every month with at least a quarter of the busiest month's
 * jobs. The season starts at the earliest of those in calendar order, which
 * suits spring-to-fall trades; a winter season that crosses New Year would
 * start in January here.
 */
export function findSeason(months: SeasonMonthRow[]): { busy: number[]; start: number } | null {
  const peak = Math.max(0, ...months.map((m) => m.jobs));
  if (peak === 0) return null;
  const busy = months
    .filter((m) => m.jobs >= Math.max(1, Math.ceil(peak * BUSY_MONTH_SHARE)))
    .map((m) => m.month)
    .sort((a, b) => a - b);
  return { busy, start: busy[0]! };
}

/** The next 1st of `month` (1-12) after `now`, as a wall-clock date. */
export function nextSeasonStart(month: number, now: Date): Date {
  const thisYear = new Date(Date.UTC(now.getUTCFullYear(), month - 1, 1));
  return thisYear > now ? thisYear : new Date(Date.UTC(now.getUTCFullYear() + 1, month - 1, 1));
}

/** Pure: turns the season rows into the relaunch answer. `now` is wall clock. */
export function buildSeasonRelaunch(input: {
  businessName: string;
  bookingPageUrl: string | null;
  customers: SeasonCustomerRow[];
  months: SeasonMonthRow[];
  /** CRM contacts with no real job in the last 12 months (imports, old leads). */
  otherContacts: number;
  now: Date;
}): SeasonRelaunch {
  const season = findSeason(input.months);
  const toReachOut = input.customers
    .filter((c) => !c.hasUpcoming)
    // Regulars first: they rebook most easily and are worth the most.
    .sort(
      (a, b) =>
        b.visits - a.visits ||
        b.paidCents - a.paidCents ||
        (b.lastAt?.getTime() ?? 0) - (a.lastAt?.getTime() ?? 0),
    );
  const booked = input.customers.filter((c) => c.hasUpcoming);

  let timing: SeasonRelaunch["timing"] = null;
  if (season) {
    const start = nextSeasonStart(season.start, input.now);
    const reachOut = new Date(start.getTime() - RELAUNCH_LEAD_WEEKS * 7 * DAY_MS);
    timing = {
      seasonStarts: longDate(start),
      reachOutFrom: longDate(reachOut > input.now ? reachOut : input.now),
      weeksBefore: RELAUNCH_LEAD_WEEKS,
    };
  }

  return {
    businessName: input.businessName,
    bookingPageUrl: input.bookingPageUrl,
    lastSeason: season
      ? {
          months: season.busy.map((m) => MONTHS[m - 1]!),
          busiestMonths: [...input.months]
            .sort((a, b) => b.jobs - a.jobs || a.month - b.month)
            .slice(0, 3)
            .map((m) => ({ month: MONTHS[m.month - 1]!, jobs: m.jobs })),
          jobs: input.months.reduce((sum, m) => sum + m.jobs, 0),
          customers: input.customers.length,
          repeatCustomers: input.customers.filter((c) => c.visits > 1).length,
        }
      : null,
    timing,
    toReachOut: {
      count: toReachOut.length,
      customers: toReachOut.slice(0, RELAUNCH_LIST_MAX).map((c) => ({
        id: c.id,
        firstName: firstNameOf(c.name),
        visits: c.visits,
        lastVisit: c.lastAt ? monthYear(c.lastAt) : null,
        lastService: c.lastService,
        spent: formatMoney(c.paidCents, { cents: false }),
        monthsBooked: [...c.months].sort((a, b) => a - b).map((m) => MONTHS[m - 1]!),
        canText: c.hasPhone,
      })),
    },
    alreadyBooked: { count: booked.length, firstNames: booked.map((c) => firstNameOf(c.name)) },
    otherContacts: input.otherContacts,
  };
}

/** Everything the relaunch answer needs, scoped to one provider. */
export async function loadSeasonRelaunch(
  providerProfileId: string,
  timeZone: string | null | undefined,
  nowInstant: Date = new Date(),
): Promise<SeasonRelaunch | null> {
  const profile = await prisma.providerProfile.findUnique({
    where: { id: providerProfileId },
    select: {
      businessName: true,
      slug: true,
      storefrontEnabled: true,
      isPubliclyVisible: true,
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

  const now = providerInstantToWallClock(nowInstant, timeZone);
  const windowStart = new Date(now.getTime() - RELAUNCH_WINDOW_DAYS * DAY_MS);

  const [customers, months, customerTotal] = await Promise.all([
    loadSeasonCustomers(providerProfileId, windowStart, now),
    loadSeasonMonths(providerProfileId, windowStart, now),
    prisma.customer.count({ where: { providerProfileId, AND: [LISTED_CUSTOMER_WHERE] } }),
  ]);

  const live = Boolean(
    profile.slug &&
    profile.storefrontEnabled &&
    isMinorStorefrontPublishable({
      isMinor: profile.user?.isMinor ?? false,
      isPubliclyVisible: profile.isPubliclyVisible ?? false,
      parentLinkStatus: profile.user?.parentLinkAsMinor?.status ?? null,
    }),
  );

  const businessName =
    profile.businessName?.trim() ||
    [profile.user?.firstName, profile.user?.lastName].filter(Boolean).join(" ") ||
    "Your business";

  return buildSeasonRelaunch({
    businessName,
    bookingPageUrl: live && profile.slug ? publicStorefrontUrl(profile.slug) : null,
    customers,
    months,
    otherContacts: Math.max(0, customerTotal - customers.length),
    now,
  });
}
