import "server-only";

import type { ProviderTier } from "@/records/db/client";

import { prisma } from "@/records/lib/prisma";
import { stripeClient } from "@/records/lib/stripe";
import { getPriceIdForTier } from "@/records/lib/stripe/tiers";
import { isBetaMode, isBetaPlanSource } from "@/records/lib/tier/beta";

export type PaidPlanTier = "GROWTH" | "SCALE";

export type PlanCheckoutOutcome =
  | { kind: "error"; status: number; error: string }
  /** Send the owner here: Stripe Checkout for a new subscription. */
  | { kind: "redirect"; url: string; tier: PaidPlanTier }
  /** Nothing to pay for: already on it, reactivated, or switched in place. */
  | {
      kind: "done";
      tier: PaidPlanTier;
      subscriptionId: string;
      updated?: true;
      reactivated?: true;
      message?: string;
    };

/**
 * Start or change a provider's Lite (GROWTH) or Pro (SCALE) subscription.
 * Shared by the in-app upgrade button and texted billing links, so both follow
 * the same rules: no paid checkout during beta or for beta accounts, reactivate
 * a canceling subscription, switch tiers in place, else open Stripe Checkout.
 */
export async function startPlanCheckout(input: {
  userId: string;
  stripeAccountId: string;
  tier: PaidPlanTier;
  /** Absolute URL Stripe returns to; success adds ?session_id=… */
  returnBase: string;
}): Promise<PlanCheckoutOutcome> {
  if (isBetaMode()) {
    return { kind: "error", status: 403, error: "Subscriptions are disabled during the beta." };
  }

  // Beta accounts keep Pro at no charge after enrollment closes; never let
  // them start a paid checkout for features they already have.
  const plan = await prisma.providerProfile.findUnique({
    where: { userId: input.userId },
    select: { planSource: true },
  });
  if (isBetaPlanSource(plan?.planSource)) {
    return { kind: "error", status: 409, error: "Your account already includes Pro at no charge." };
  }

  const { tier, stripeAccountId } = input;
  const connectedAccount = await prisma.connectedAccount.findUnique({
    where: { stripeAccountId },
    include: { subscription: true },
  });

  const priceId = getPriceIdForTier(tier);
  if (!priceId) {
    console.error(
      `[stripe/subscription] Missing STRIPE_PRICE_ID_${tier} — subscription checkout cannot start. Configure it in the deployment environment.`,
    );
    return {
      kind: "error",
      status: 503,
      error: "Upgrades are temporarily unavailable. Please try again later.",
    };
  }

  const existingSub = connectedAccount?.subscription;
  const isActive = existingSub?.status === "active" || existingSub?.status === "trialing";

  if (isActive && existingSub.priceId === priceId) {
    if (existingSub.cancelAtPeriodEnd) {
      await stripeClient.subscriptions.update(existingSub.stripeSubscriptionId, {
        cancel_at_period_end: false,
      });
      await prisma.connectedAccountSubscription.update({
        where: { stripeSubscriptionId: existingSub.stripeSubscriptionId },
        data: { cancelAtPeriodEnd: false },
      });
      return {
        kind: "done",
        updated: true,
        reactivated: true,
        tier,
        subscriptionId: existingSub.stripeSubscriptionId,
      };
    }
    return {
      kind: "done",
      message: "Already subscribed to this tier.",
      tier,
      subscriptionId: existingSub.stripeSubscriptionId,
    };
  }

  if (isActive && existingSub) {
    const stripeSub = await stripeClient.subscriptions.retrieve(existingSub.stripeSubscriptionId);
    const itemId = stripeSub.items.data[0]?.id;
    if (!itemId) return { kind: "error", status: 500, error: "Subscription has no items." };

    const updated = await stripeClient.subscriptions.update(existingSub.stripeSubscriptionId, {
      items: [{ id: itemId, price: priceId }],
      metadata: { village_tier: tier },
      proration_behavior: "create_prorations",
      cancel_at_period_end: false,
    });

    await prisma.connectedAccountSubscription.update({
      where: { stripeSubscriptionId: existingSub.stripeSubscriptionId },
      data: { priceId, status: updated.status, cancelAtPeriodEnd: false },
    });

    if (connectedAccount) {
      await prisma.providerProfile.updateMany({
        where: { userId: connectedAccount.userId },
        data: { tier: tier as ProviderTier },
      });
    }

    return { kind: "done", updated: true, tier, subscriptionId: existingSub.stripeSubscriptionId };
  }

  const session = await stripeClient.checkout.sessions.create({
    customer_account: stripeAccountId,
    mode: "subscription",
    line_items: [{ price: priceId, quantity: 1 }],
    subscription_data: { metadata: { village_tier: tier } },
    success_url: `${input.returnBase}?session_id={CHECKOUT_SESSION_ID}`,
    cancel_url: input.returnBase,
  });
  if (!session.url)
    return { kind: "error", status: 502, error: "Stripe did not return a checkout link." };

  return { kind: "redirect", url: session.url, tier };
}
