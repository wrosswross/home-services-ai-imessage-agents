import "server-only";

import { planNameLabel } from "@/records/lib/autopay/plan-name";
import { prisma } from "@/records/lib/prisma";
import { providerDisplayName } from "@/records/lib/provider/display-name";

import { currentOrLastSeasonYear, isSeasonal } from "../season-coverage";
import { resolveProviderTimeZone } from "../timezone";
import { visitsInSeason } from "./season-dates";
import type { RenewalCandidate } from "./proposal";

/** Plans that can be asked: running, or paused or behind but not ended. */
const RENEWABLE_STATUSES = ["active", "paused", "past_due"] as const;
/** Sent and not paid yet: what "owes money" means on the review. */
const OWED_INVOICE_STATUSES = ["sent", "viewed", "overdue"] as const;

export type RenewalContext = {
  providerProfileId: string;
  timeZone: string;
  businessName: string;
  candidates: RenewalCandidate[];
  /** Season months per agreement, for the schedule. */
  seasons: Map<string, { startMonth: number; endMonth: number }>;
};

/**
 * Plan name as the owner wrote it, or the service's name: the autopay
 * terms' name (autopayPlanName), so the ask and the terms name it alike.
 */
export function renewalPlanName(plan: {
  title: string | null;
  providerService: { name: string } | null;
}): string {
  return planNameLabel(plan);
}

/**
 * Seasonal plans whose next season hasn't been agreed yet, with what the
 * review needs: next season's first visit and visit count, today's price,
 * and any unpaid balance. A plan already asked for that season is left out
 * unless it was only held back last time (so it can be asked now).
 */
export async function loadRenewalContext(
  providerProfileId: string,
  now: Date = new Date(),
): Promise<RenewalContext> {
  const provider = await prisma.providerProfile.findUniqueOrThrow({
    where: { id: providerProfileId },
    select: {
      timezone: true,
      businessName: true,
      user: { select: { firstName: true, lastName: true } },
    },
  });
  const timeZone = resolveProviderTimeZone(provider.timezone);
  const businessName = providerDisplayName({
    businessName: provider.businessName,
    firstName: provider.user.firstName,
    lastName: provider.user.lastName,
  });

  const plans = await prisma.serviceAgreement.findMany({
    where: {
      providerProfileId,
      status: { in: [...RENEWABLE_STATUSES] },
      seasonStartMonth: { not: null },
      seasonEndMonth: { not: null },
      renewedThroughSeason: { not: null },
    },
    select: {
      id: true,
      customerId: true,
      title: true,
      recurringPriceCents: true,
      seasonStartMonth: true,
      seasonEndMonth: true,
      renewedThroughSeason: true,
      providerService: { select: { name: true } },
      customer: { select: { name: true, phone: true } },
      recurrenceRule: {
        select: {
          frequency: true,
          interval: true,
          endDate: true,
          bookings: { orderBy: { scheduledAt: "asc" }, take: 1, select: { scheduledAt: true } },
        },
      },
      renewals: {
        select: { seasonYear: true, heldBackReason: true, noticeAt: true },
      },
    },
  });

  // What's left to pay: sent and unpaid, minus any charge already going
  // through on the saved card. Village has no partial payments, so an unpaid
  // invoice's balance is its total. Imported history isn't counted.
  const owedRows = await prisma.invoice.groupBy({
    by: ["customerId"],
    where: {
      providerProfileId,
      status: { in: [...OWED_INVOICE_STATUSES] },
      autopayStatus: { notIn: ["processing", "succeeded"] },
      paidAt: null,
      NOT: { source: "import" },
      customerId: { in: [...new Set(plans.map((p) => p.customerId))] },
    },
    _sum: { totalCents: true },
  });
  const owed = new Map(owedRows.map((r) => [r.customerId, r._sum.totalCents ?? 0]));

  const candidates: RenewalCandidate[] = [];
  const seasons = new Map<string, { startMonth: number; endMonth: number }>();
  for (const plan of plans) {
    const season = { startMonth: plan.seasonStartMonth, endMonth: plan.seasonEndMonth };
    if (!isSeasonal(season) || plan.renewedThroughSeason == null) continue;
    const anchor = plan.recurrenceRule.bookings[0]?.scheduledAt;
    if (!anchor) continue;

    // The season after the one running now (or the one that last ended).
    const target = (currentOrLastSeasonYear(now, season, timeZone) as number) + 1;
    // Already agreed (sold for next season), or lapsed long ago: nothing to ask.
    if (plan.renewedThroughSeason !== target - 1) continue;
    const existing = plan.renewals.find((r) => r.seasonYear === target);
    if (existing && !(existing.heldBackReason && !existing.noticeAt)) continue;

    const visits = visitsInSeason(
      {
        anchor,
        frequency: plan.recurrenceRule.frequency,
        interval: plan.recurrenceRule.interval,
        endDate: plan.recurrenceRule.endDate,
      },
      season,
      target,
      timeZone,
    );
    const firstVisitAt = visits[0];
    if (!firstVisitAt) continue;

    seasons.set(plan.id, season);
    candidates.push({
      agreementId: plan.id,
      customerId: plan.customerId,
      customerName: plan.customer.name,
      hasPhone: Boolean(plan.customer.phone?.trim()),
      planName: renewalPlanName(plan),
      frequency: plan.recurrenceRule.frequency,
      interval: plan.recurrenceRule.interval,
      oldPriceCents: plan.recurringPriceCents,
      owedCents: owed.get(plan.customerId) ?? 0,
      seasonYear: target,
      firstVisitAt,
      visitCount: visits.length,
    });
  }

  return { providerProfileId, timeZone, businessName, candidates, seasons };
}
