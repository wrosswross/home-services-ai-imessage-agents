import "server-only";

import { prisma } from "@/records/lib/prisma";
import { providerDisplayName } from "@/records/lib/provider/display-name";
import { getSiteUrl } from "@/records/lib/site-url";

import { issueAutopayOffToken, verifyAutopayOffToken } from "./autopay-off-token";
import { autopayPlanName } from "./plan-name";
import { mirrorPaymentEvent } from "./payment-events";

/** Public path of the homeowner's "Turn off automatic payments" page. */
export const AUTOPAY_OFF_PATH = "/autopay-off";

/** The turn-off link for a plan, or null when links can't be signed here. */
export function autopayOffUrl(
  input: { customerId: string; serviceAgreementId: string },
  origin = getSiteUrl(),
): string | null {
  const token = issueAutopayOffToken(input);
  return token ? `${origin.replace(/\/$/, "")}${AUTOPAY_OFF_PATH}/${token}` : null;
}

export type AutopayOffPage =
  | { ok: true; businessName: string; planName: string; autopayOn: boolean }
  | { ok: false; reason: "invalid_link" | "not_found" };

async function loadAgreement(token: string) {
  const claims = verifyAutopayOffToken(token);
  if (!claims) return null;
  // The token carries ids only; the plan must still belong to that customer.
  return prisma.serviceAgreement.findFirst({
    where: { id: claims.serviceAgreementId, customerId: claims.customerId },
    select: {
      id: true,
      customerId: true,
      providerProfileId: true,
      autopayEnabled: true,
      title: true,
      // "On" means a consent the homeowner can still revoke, not the owner's
      // switch: whatever the switch says, a homeowner can always take it back.
      paymentAuthorizations: {
        where: { acceptedAt: { not: null }, revokedAt: null },
        select: { id: true },
        take: 1,
      },
      providerService: { select: { name: true } },
      customer: { select: { name: true, providerProfileId: true } },
      providerProfile: {
        select: { businessName: true, user: { select: { firstName: true, lastName: true } } },
      },
    },
  });
}

function names(agreement: NonNullable<Awaited<ReturnType<typeof loadAgreement>>>) {
  return {
    businessName: providerDisplayName({
      businessName: agreement.providerProfile.businessName,
      firstName: agreement.providerProfile.user.firstName,
      lastName: agreement.providerProfile.user.lastName,
    }),
    // The same name the terms and the card page use.
    planName: autopayPlanName(agreement),
  };
}

/**
 * Not behind the autopay rollout flag on purpose: the promise in the terms
 * holds for every saved card, so turning off must keep working even if the
 * flag is switched off later.
 */
export async function loadAutopayOffPage(token: string): Promise<AutopayOffPage> {
  if (!verifyAutopayOffToken(token)) return { ok: false, reason: "invalid_link" };
  const agreement = await loadAgreement(token);
  if (!agreement || agreement.customer.providerProfileId !== agreement.providerProfileId) {
    return { ok: false, reason: "not_found" };
  }
  return { ok: true, ...names(agreement), autopayOn: agreement.paymentAuthorizations.length > 0 };
}

export type TurnOffAutopayResult =
  | { ok: true; alreadyOff: boolean; businessName: string; planName: string }
  | { ok: false; reason: "invalid_link" | "not_found" };

/**
 * The homeowner turned off automatic payments for one plan. Autopay goes off
 * on the plan and every accepted consent for it is revoked, so no charge can
 * start from it again (charge eligibility needs an unrevoked authorization).
 * Visits keep running and get the pay link. A charge already sent to Stripe
 * settles as it was; a queued one becomes a pay link. The owner turns autopay back on only with a new card
 * save, which writes a new authorization.
 */
export async function turnOffAutopay(
  token: string,
  now = new Date(),
): Promise<TurnOffAutopayResult> {
  const agreement = await loadAgreement(token);
  if (!agreement) {
    return { ok: false, reason: verifyAutopayOffToken(token) ? "not_found" : "invalid_link" };
  }
  if (agreement.customer.providerProfileId !== agreement.providerProfileId) {
    return { ok: false, reason: "not_found" };
  }

  const { revoked, turnedOff } = await prisma.$transaction(async (tx) => {
    const off = await tx.serviceAgreement.updateMany({
      where: { id: agreement.id, autopayEnabled: true },
      data: { autopayEnabled: false },
    });
    const rev = await tx.paymentAuthorization.updateMany({
      where: {
        serviceAgreementId: agreement.id,
        customerId: agreement.customerId,
        providerProfileId: agreement.providerProfileId,
        revokedAt: null,
      },
      data: { revokedAt: now },
    });
    // A visit already queued for its charge is left alone: the charge step
    // re-checks eligibility, sees autopay off and sends the pay link instead.
    return { revoked: rev.count, turnedOff: off.count };
  });

  const { businessName, planName } = names(agreement);
  const alreadyOff = turnedOff === 0 && revoked === 0;
  if (!alreadyOff) {
    await mirrorPaymentEvent(agreement.providerProfileId, {
      kind: "autopay_turned_off",
      idempotencyKey: `autopay-off:${agreement.id}:${now.toISOString().slice(0, 10)}`,
      customerId: agreement.customerId,
      serviceAgreementId: agreement.id,
      summary: `${agreement.customer.name} turned off automatic payments for ${planName}`,
    });
  }
  return { ok: true, alreadyOff, businessName, planName };
}
