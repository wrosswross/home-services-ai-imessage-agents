import "server-only";

import { prisma } from "@/records/lib/prisma";
import { stripeClient } from "@/records/lib/stripe";
import { ensureConnectAccount } from "@/records/lib/stripe/ensure-connect-account";
import { PROVIDER_PLAN_CONFIG, resolveProviderPlan, type ProviderPlan } from "@/records/lib/tier/features";
import { getProviderPlanAccess } from "@/records/lib/tier/provider-access";
import { ensureUsageCycleCurrentFor } from "@/records/lib/usage-cycle";

import { startPlanCheckout } from "./plan-checkout";
import { spendBillingLink, type OpenBillingLink } from "./links";

/** Usage limits the overage page offers, in cents. Same as the in-app sheet. Null = no limit. */
export const OVERAGE_LIMITS_CENTS = [1000, 2500, 5000] as const;

/** Message keys (Billing.link.*) the page shows; keeps copy out of this module. */
export type RedeemNotice =
  | "alreadyOnPlan"
  | "betaComplimentary"
  | "appleBilled"
  | "noCardYet"
  | "noOverageOnPlan"
  | "overageOn"
  | "reactivated"
  | "switched"
  | "linkUsed"
  | "unavailable";

export type RedeemOutcome =
  | { kind: "redirect"; url: string }
  | { kind: "notice"; notice: RedeemNotice };

/** Plan state the page needs before the owner taps anything. */
export async function planFor(userId: string): Promise<{
  plan: ProviderPlan;
  planSource: string | null;
}> {
  const access = await getProviderPlanAccess(userId);
  return { plan: resolveProviderPlan(access), planSource: access.planSource ?? null };
}

/**
 * Do what the link is for. Only called from the page's button (a POST), never
 * on GET, so link previews can't spend a card link or start a checkout.
 */
export async function redeemBillingLink(
  link: OpenBillingLink,
  options: { returnBase: string; limitCents?: number | null },
): Promise<RedeemOutcome> {
  const { plan, planSource } = await planFor(link.userId);
  if (plan === "BETA") return { kind: "notice", notice: "betaComplimentary" };
  if (planSource === "apple") return { kind: "notice", notice: "appleBilled" };

  if (link.action === "lite" || link.action === "pro") {
    const tier = link.action === "lite" ? "GROWTH" : "SCALE";
    if (plan === tier) return { kind: "notice", notice: "alreadyOnPlan" };

    const account = await ensureConnectAccount(link.userId);
    if (!account.ok) return { kind: "notice", notice: "unavailable" };
    const outcome = await startPlanCheckout({
      userId: link.userId,
      stripeAccountId: account.accountId,
      tier,
      returnBase: options.returnBase,
    });
    await spendBillingLink(link);
    if (outcome.kind === "redirect") return { kind: "redirect", url: outcome.url };
    if (outcome.kind === "done") {
      return {
        kind: "notice",
        notice: outcome.reactivated
          ? "reactivated"
          : outcome.updated
            ? "switched"
            : "alreadyOnPlan",
      };
    }
    return { kind: "notice", notice: "unavailable" };
  }

  if (link.action === "update_card") {
    const connected = await prisma.connectedAccount.findUnique({
      where: { userId: link.userId },
      select: { stripeAccountId: true, subscription: { select: { id: true } } },
    });
    if (!connected?.subscription) return { kind: "notice", notice: "noCardYet" };
    // Spend first: a second tap must not open a second portal session.
    if (!(await spendBillingLink(link))) return { kind: "notice", notice: "linkUsed" };
    const session = await stripeClient.billingPortal.sessions.create({
      customer_account: connected.stripeAccountId,
      return_url: options.returnBase,
    });
    return { kind: "redirect", url: session.url };
  }

  // usage_overage: consent to $0.50 per task past the included ones, for the
  // rest of this usage cycle, up to the picked limit. Same write as the in-app
  // sheet (/api/provider/vinny/overage).
  if (PROVIDER_PLAN_CONFIG[plan].vinnyOverageCents === null) {
    return { kind: "notice", notice: "noOverageOnPlan" };
  }
  const limitCents = options.limitCents ?? null;
  if (limitCents !== null && !(OVERAGE_LIMITS_CENTS as readonly number[]).includes(limitCents)) {
    return { kind: "notice", notice: "unavailable" };
  }
  const cycle = await ensureUsageCycleCurrentFor(link.providerProfileId);
  await prisma.providerProfile.update({
    where: { id: link.providerProfileId },
    data: { vinnyOverageAcceptedFor: cycle.usageCycleStart, vinnyOverageLimitCents: limitCents },
  });
  await spendBillingLink(link);
  return { kind: "notice", notice: "overageOn" };
}
