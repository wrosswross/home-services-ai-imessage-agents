import { isAutopayOnForProvider } from "@/records/lib/autopay/rollout";
import { customerDisplayName } from "@/records/lib/forms/present-contact";
import { prisma } from "@/records/lib/prisma";
import { providerDisplayName } from "@/records/lib/provider/display-name";
import { getZonedParts, resolveProviderTimeZone } from "@/records/lib/service-agreements/timezone";

import { createPlanSignUpSession } from "./create-sign-up-session";
import { monthInSeason, type PlanCadence, type PlanOffer } from "./plan-offer";
import { loadPlanStart } from "./plan-start";

/**
 * Vinny's plan offer after a one-time job. Village
 * decides whether there is a plan to offer and makes the sign-up page; comms
 * asks the one question and, on a yes, texts the link. The plan offered is
 * the business's own most common plan (the job's service first), so no new
 * owner setting is needed beyond turning the offer on.
 */

const LIVE_PLAN_STATUSES = ["active", "pending", "paused", "past_due"] as const;
/** The job is done (paid or not). */
const DONE_STATUSES: ReadonlySet<string> = new Set(["completed", "confirmed", "paid_out"]);

export type PlanOfferAfterJob =
  | {
      available: true;
      url: string;
      offer: PlanOffer;
      serviceName: string;
      /** The street's weekday (0 Sunday) for "You can confirm Tuesdays", or null. */
      streetWeekday: number | null;
      /** Off season now: the question says "next season". */
      nextSeason: boolean;
      cardAvailable: boolean;
      businessName: string;
      customerId: string;
      customerFirstName: string;
      customerPhone: string | null;
    }
  | {
      available: false;
      reason:
        | "not_found"
        | "not_completed"
        | "plan_visit"
        | "no_customer"
        | "has_plan"
        | "no_offer"
        | "no_address";
    };

export function cadenceFromRule(rule: { frequency: string; interval: number }): PlanCadence | null {
  if (rule.frequency === "monthly" && rule.interval === 1) return "monthly";
  if (rule.frequency !== "weekly") return null;
  if (rule.interval === 1) return "weekly";
  if (rule.interval === 2) return "every_2_weeks";
  if (rule.interval === 3) return "every_3_weeks";
  if (rule.interval === 4) return "every_4_weeks";
  return null;
}

type PlanRow = {
  providerServiceId: string | null;
  recurringPriceCents: number;
  seasonStartMonth: number | null;
  seasonEndMonth: number | null;
  recurrenceRule: { frequency: string; interval: number };
  providerService: { name: string } | null;
};

/** Pure: the most common plan, the job's own service first. Ties go to the higher count of that service. */
export function mostCommonPlan(
  plans: PlanRow[],
  preferServiceId: string | null,
): { offer: PlanOffer; providerServiceId: string; serviceName: string } | null {
  const tally = new Map<string, { count: number; row: PlanRow; cadence: PlanCadence }>();
  for (const row of plans) {
    const cadence = cadenceFromRule(row.recurrenceRule);
    if (!cadence || !row.providerServiceId || row.recurringPriceCents < 100 || !row.providerService)
      continue;
    const key = [
      row.providerServiceId,
      cadence,
      row.recurringPriceCents,
      row.seasonStartMonth,
      row.seasonEndMonth,
    ].join("|");
    const entry = tally.get(key) ?? { count: 0, row, cadence };
    entry.count += 1;
    tally.set(key, entry);
  }
  const ranked = [...tally.values()].sort((a, b) => {
    const aSame = a.row.providerServiceId === preferServiceId ? 1 : 0;
    const bSame = b.row.providerServiceId === preferServiceId ? 1 : 0;
    return (
      bSame - aSame || b.count - a.count || a.row.recurringPriceCents - b.row.recurringPriceCents
    );
  });
  const best = ranked[0];
  if (!best) return null;
  return {
    offer: {
      frequency: best.cadence,
      pricePerVisitCents: best.row.recurringPriceCents,
      seasonStartMonth: best.row.seasonStartMonth,
      seasonEndMonth: best.row.seasonEndMonth,
    },
    providerServiceId: best.row.providerServiceId!,
    serviceName: best.row.providerService!.name,
  };
}

export async function preparePlanOfferAfterJob(input: {
  providerProfileId: string;
  bookingId: string;
  now?: Date;
}): Promise<PlanOfferAfterJob> {
  const now = input.now ?? new Date();
  // Scoped to the provider: comms passes its resolved tenant, and a booking
  // from another business is "not found".
  const booking = await prisma.booking.findFirst({
    where: { id: input.bookingId, providerProfileId: input.providerProfileId },
    select: {
      id: true,
      status: true,
      serviceAgreementId: true,
      recurrenceRuleId: true,
      providerServiceId: true,
      customerId: true,
      customerPhone: true,
      providerProfile: {
        select: {
          businessName: true,
          timezone: true,
          tier: true,
          planSource: true,
          stripeConnectId: true,
          user: { select: { firstName: true, lastName: true } },
        },
      },
    },
  });
  if (!booking) return { available: false, reason: "not_found" };
  if (!DONE_STATUSES.has(booking.status)) return { available: false, reason: "not_completed" };
  // A plan visit or a repeat job is already standing work: nothing to offer.
  if (booking.serviceAgreementId || booking.recurrenceRuleId)
    return { available: false, reason: "plan_visit" };

  const phoneDigits = booking.customerPhone?.replace(/\D/g, "") ?? "";
  const customer = booking.customerId
    ? await prisma.customer.findFirst({
        where: { id: booking.customerId, providerProfileId: input.providerProfileId },
        select: { id: true, name: true, phone: true, latitude: true, longitude: true },
      })
    : phoneDigits.length >= 10
      ? await prisma.customer.findFirst({
          where: {
            providerProfileId: input.providerProfileId,
            phone: { endsWith: phoneDigits.slice(-10) },
          },
          select: { id: true, name: true, phone: true, latitude: true, longitude: true },
        })
      : null;
  if (!customer) return { available: false, reason: "no_customer" };

  const livePlan = await prisma.serviceAgreement.findFirst({
    where: {
      providerProfileId: input.providerProfileId,
      customerId: customer.id,
      status: { in: [...LIVE_PLAN_STATUSES] },
    },
    select: { id: true },
  });
  if (livePlan) return { available: false, reason: "has_plan" };

  const plans = await prisma.serviceAgreement.findMany({
    where: {
      providerProfileId: input.providerProfileId,
      status: { in: ["active", "paused", "past_due"] },
    },
    select: {
      providerServiceId: true,
      recurringPriceCents: true,
      seasonStartMonth: true,
      seasonEndMonth: true,
      recurrenceRule: { select: { frequency: true, interval: true } },
      providerService: { select: { name: true } },
    },
    take: 500,
  });
  const pick = mostCommonPlan(plans, booking.providerServiceId);
  if (!pick) return { available: false, reason: "no_offer" };

  const session = await createPlanSignUpSession({
    providerProfileId: input.providerProfileId,
    customerId: customer.id,
    providerServiceId: pick.providerServiceId,
    offer: pick.offer,
    source: "text",
    bookingId: booking.id,
    now,
  });
  if (!session.ok) {
    return {
      available: false,
      reason: session.reason === "no_address" ? "no_address" : "no_customer",
    };
  }

  const start = await loadPlanStart({
    providerProfileId: input.providerProfileId,
    latitude: customer.latitude == null ? null : Number(customer.latitude),
    longitude: customer.longitude == null ? null : Number(customer.longitude),
    season: pick.offer,
    now,
  });
  const provider = booking.providerProfile;
  const month = getZonedParts(now, resolveProviderTimeZone(provider.timezone)).month;

  return {
    available: true,
    url: session.url,
    offer: pick.offer,
    serviceName: pick.serviceName,
    streetWeekday: start.streetWeekday,
    nextSeason: !monthInSeason(month, pick.offer),
    cardAvailable:
      isAutopayOnForProvider({
        id: input.providerProfileId,
        tier: provider.tier,
        planSource: provider.planSource,
      }) && Boolean(provider.stripeConnectId),
    businessName: providerDisplayName({
      businessName: provider.businessName,
      firstName: provider.user.firstName,
      lastName: provider.user.lastName,
    }),
    customerId: customer.id,
    customerFirstName: customerDisplayName(customer.name),
    customerPhone: customer.phone ?? booking.customerPhone ?? null,
  };
}
