import "server-only";

import { prisma } from "@/records/lib/prisma";
import { providerDisplayName } from "@/records/lib/provider/display-name";

import type { CardLinkChannel } from "./card-link-token";
import { createCardLink, type CreateCardLinkResult } from "./create-card-link";
import { autopayPlanName } from "./plan-name";

/**
 * The one card step after any plan acceptance. Every path
 * that sells a plan ends here: a yes on a quote, the door (Present mode on
 * the owner's phone), the sign-up page, and the link Vinny texts. Callers
 * get a signed token for the plan and render `<CardStep token=... />`
 * (src/components/autopay/card-step.tsx), or text the URL. The step shows
 * the counsel-approved terms, opens Stripe Checkout in setup mode, and
 * writes the PaymentAuthorization with this channel. The plan sign-up flows
 * call this; they must not build their own card entry.
 */
export type PlanCardStepResult =
  | {
      ok: true;
      /** Pass to <CardStep token>. */
      token: string;
      /** The standalone card page, for a text. */
      url: string;
      serviceAgreementId: string;
      /** The owner marked the plan "card required": hide the skip. */
      cardRequired: boolean;
      expiresAt: Date;
      /** Customer-facing names, for a text that carries the link. */
      businessName: string;
      planName: string;
    }
  | { ok: false; reason: Exclude<CreateCardLinkResult, { ok: true }>["reason"] };

export async function startPlanCardStep(input: {
  providerProfileId: string;
  serviceAgreementId: string;
  /**
   * quote_acceptance for a yes on a quote or the sign-up page on the
   * customer's device, in_person for the door, card_page for a texted link.
   */
  channel: CardLinkChannel;
}): Promise<PlanCardStepResult> {
  // Scoped to the provider, so a caller acting for one tenant can't start a
  // card step on another tenant's plan.
  const agreement = await prisma.serviceAgreement.findFirst({
    where: { id: input.serviceAgreementId, providerProfileId: input.providerProfileId },
    select: {
      id: true,
      customerId: true,
      cardRequired: true,
      title: true,
      providerService: { select: { name: true } },
      providerProfile: {
        select: { businessName: true, user: { select: { firstName: true, lastName: true } } },
      },
    },
  });
  if (!agreement) return { ok: false, reason: "plan_not_found" };

  const link = await createCardLink(agreement.customerId, agreement.id, {
    channel: input.channel,
    providerProfileId: input.providerProfileId,
  });
  if (!link.ok) return link;
  return {
    ok: true,
    token: link.token,
    url: link.url,
    serviceAgreementId: link.serviceAgreementId,
    cardRequired: agreement.cardRequired,
    expiresAt: link.expiresAt,
    businessName: providerDisplayName({
      businessName: agreement.providerProfile.businessName,
      firstName: agreement.providerProfile.user.firstName,
      lastName: agreement.providerProfile.user.lastName,
    }),
    // Same fallback as the card page, so the text and the terms name one plan.
    planName: autopayPlanName(agreement),
  };
}
