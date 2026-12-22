import "server-only";

import { prisma } from "@/records/lib/prisma";
import { getSiteUrl } from "@/records/lib/site-url";

import { issueCardLinkToken, type CardLinkChannel } from "./card-link-token";
import { isAutopayOnForProvider, isAutopayRolledOutForProvider } from "./rollout";

/** Public path of the standalone "Save a card" page. */
export const SAVE_CARD_PATH = "/save-card";

export function saveCardPageUrl(token: string, origin = getSiteUrl()): string {
  return `${origin.replace(/\/$/, "")}${SAVE_CARD_PATH}/${token}`;
}

export type CreateCardLinkResult =
  | {
      ok: true;
      url: string;
      /** The signed token in the URL, for pages that embed the card step. */
      token: string;
      serviceAgreementId: string;
      expiresAt: Date;
    }
  | {
      ok: false;
      reason:
        | "customer_not_found"
        | "plan_not_found"
        /** No id given and the customer has zero or several open plans. */
        | "plan_required"
        | "plan_ended"
        /** Autopay isn't live for this provider: the flag is off and they aren't in the pilot list. */
        | "not_rolled_out"
        /** The provider's plan lacks the autopay feature (Free). */
        | "not_on_plan"
        | "no_connected_account"
        /** Signing secret not configured. */
        | "unavailable";
    };

const OPEN_PLAN_STATUSES = ["draft", "pending", "active", "paused", "past_due"] as const;

/**
 * The link a homeowner opens to save a card for a plan (used by
 * failed-charge texts, the owner's "Send card link", and Vinny). The terms
 * name the plan and its price, so a link is always for one plan: pass
 * serviceAgreementId, or leave it out only when the customer has exactly
 * one open plan.
 */
export async function createCardLink(
  customerId: string,
  serviceAgreementId?: string | null,
  options: {
    /** Where the homeowner will agree. Defaults to card_page (a texted link). */
    channel?: CardLinkChannel;
    /** When the caller acts for one provider (comms, owner routes): the customer must be theirs. */
    providerProfileId?: string;
  } = {},
): Promise<CreateCardLinkResult> {
  const customer = await prisma.customer.findFirst({
    where: {
      id: customerId,
      ...(options.providerProfileId ? { providerProfileId: options.providerProfileId } : {}),
    },
    select: {
      id: true,
      providerProfileId: true,
      providerProfile: { select: { tier: true, planSource: true, stripeConnectId: true } },
    },
  });
  if (!customer) return { ok: false, reason: "customer_not_found" };
  const provider = customer.providerProfile;
  // Two reasons, so a Pro owner is never told autopay needs Lite or Pro.
  if (!isAutopayRolledOutForProvider(customer.providerProfileId)) {
    return { ok: false, reason: "not_rolled_out" };
  }
  if (!isAutopayOnForProvider({ id: customer.providerProfileId, ...provider })) {
    return { ok: false, reason: "not_on_plan" };
  }
  if (!provider.stripeConnectId) return { ok: false, reason: "no_connected_account" };

  let agreementId: string;
  if (serviceAgreementId) {
    // Scoped to the customer and its provider so a caller can't mint a link
    // that pairs one tenant's homeowner with another tenant's plan.
    const agreement = await prisma.serviceAgreement.findFirst({
      where: {
        id: serviceAgreementId,
        customerId: customer.id,
        providerProfileId: customer.providerProfileId,
      },
      select: { id: true, status: true },
    });
    if (!agreement) return { ok: false, reason: "plan_not_found" };
    if (agreement.status === "ended") return { ok: false, reason: "plan_ended" };
    agreementId = agreement.id;
  } else {
    const open = await prisma.serviceAgreement.findMany({
      where: {
        customerId: customer.id,
        providerProfileId: customer.providerProfileId,
        status: { in: [...OPEN_PLAN_STATUSES] },
      },
      select: { id: true },
      take: 2,
    });
    const only = open.length === 1 ? open[0] : undefined;
    if (!only) return { ok: false, reason: "plan_required" };
    agreementId = only.id;
  }

  const issued = issueCardLinkToken({
    customerId: customer.id,
    serviceAgreementId: agreementId,
    channel: options.channel ?? "card_page",
  });
  if (!issued) return { ok: false, reason: "unavailable" };
  return {
    ok: true,
    url: saveCardPageUrl(issued.token),
    token: issued.token,
    serviceAgreementId: agreementId,
    expiresAt: issued.expiresAt,
  };
}
