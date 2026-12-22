import { prisma } from "@/records/lib/prisma";
import type { Prisma, PricingType } from "@/records/db/client";

export type ActivationGateKey = "services" | "availability" | "payouts" | "communications";

export type ActivationGates = Record<ActivationGateKey, boolean>;

export type ActivationReadiness = {
  gates: ActivationGates;
  readyToPublish: boolean;
  missingGates: ActivationGateKey[];
};

export type ActivationProfileState = {
  slug: string | null;
  storefrontEnabled: boolean;
  customerCommunicationsReviewedAt: Date | null;
  stripeConnectId: string | null;
  availabilityCount: number;
  readyServiceCount: number;
};

export type ActivationServiceState = {
  pricingType: PricingType;
  basePriceCents: number;
  unitLabel: string | null;
};

/** Every persisted activation mode must be complete enough for its storefront flow. */
export function isActivationReadyService(service: ActivationServiceState): boolean {
  // starts_at + 0 is quote-only; starts_at + positive is confirm-later.
  if (service.pricingType === "starts_at") return service.basePriceCents >= 0;
  if (service.basePriceCents <= 0) return false;
  return service.pricingType !== "per_unit" || Boolean(service.unitLabel?.trim());
}

export const ACTIVATION_READY_SERVICE_WHERE = {
  OR: [
    { pricingType: "starts_at", basePriceCents: { gte: 0 } },
    {
      pricingType: { in: ["flat", "hourly"] },
      basePriceCents: { gt: 0 },
    },
    {
      pricingType: "per_unit",
      basePriceCents: { gt: 0 },
      unitLabel: { not: "" },
    },
  ],
} satisfies Prisma.ProviderServiceWhereInput;

const PUBLISH_REQUIRED_GATES: ActivationGateKey[] = ["services", "availability", "communications"];

/** Builds the single readiness decision shared by status UI and publish APIs. */
export function evaluateActivationReadiness(state: ActivationProfileState): ActivationReadiness {
  // A published storefront is already customer-facing. Grandfather it as
  // ready so the rollout cannot put established providers back into setup.
  // Newly published storefronts still pass every gate before this flag is set.
  if (state.storefrontEnabled) {
    return {
      gates: {
        services: true,
        availability: true,
        payouts: true,
        communications: true,
      },
      readyToPublish: true,
      missingGates: [],
    };
  }

  const gates: ActivationGates = {
    services: state.readyServiceCount > 0,
    availability: state.availabilityCount > 0,
    payouts: state.stripeConnectId !== null,
    communications: state.customerCommunicationsReviewedAt !== null,
  };
  // Payouts is reported but never blocks publishing: owners set it up the
  // first time they send an invoice. Bookings work without it; customers
  // just aren't charged online until it's done.
  const missingGates = PUBLISH_REQUIRED_GATES.filter((key) => !gates[key]);

  return {
    gates,
    readyToPublish: state.slug !== null && missingGates.length === 0,
    missingGates,
  };
}

export async function loadActivationProfileState(
  userId: string,
): Promise<ActivationProfileState | null> {
  const profile = await prisma.providerProfile.findUnique({
    where: { userId },
    select: {
      slug: true,
      storefrontEnabled: true,
      customerCommunicationsReviewedAt: true,
      stripeConnectId: true,
      _count: {
        select: {
          availability: { where: { isActive: true } },
          providerServices: {
            where: {
              isActive: true,
              deletedAt: null,
              ...ACTIVATION_READY_SERVICE_WHERE,
            },
          },
        },
      },
    },
  });
  if (!profile) return null;

  return {
    slug: profile.slug,
    storefrontEnabled: profile.storefrontEnabled,
    customerCommunicationsReviewedAt: profile.customerCommunicationsReviewedAt,
    stripeConnectId: profile.stripeConnectId,
    availabilityCount: profile._count.availability,
    readyServiceCount: profile._count.providerServices,
  };
}
