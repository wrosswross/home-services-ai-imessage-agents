import { prisma } from "@/records/lib/prisma";
import { stripeClient } from "@/records/lib/stripe";

/** Records that payouts are ready. Keeps the first time; later calls are no-ops. */
export async function markPayoutsReady(stripeAccountId: string): Promise<void> {
  await prisma.providerProfile.updateMany({
    where: { stripeConnectId: stripeAccountId, payoutsReadyAt: null },
    data: { payoutsReadyAt: new Date() },
  });
}

/** Whether Stripe reports card payments active for this account right now. */
export async function fetchCardPaymentsActive(stripeAccountId: string): Promise<boolean> {
  const account = await stripeClient.v2.core.accounts.retrieve(stripeAccountId, {
    include: ["configuration.merchant"],
  });
  return account?.configuration?.merchant?.capabilities?.card_payments?.status === "active";
}

/**
 * Payouts are ready once Stripe has turned on card payments. Asks Stripe only
 * while an account is unfinished, then remembers the answer, so finished
 * providers never pay for the lookup. If Stripe can't be reached, an existing
 * account counts as ready rather than nagging over a hiccup.
 */
export async function resolvePayoutsReady(profile: {
  stripeConnectId: string | null;
  payoutsReadyAt: Date | null;
}): Promise<boolean> {
  if (profile.payoutsReadyAt) return true;
  if (!profile.stripeConnectId) return false;
  try {
    const active = await fetchCardPaymentsActive(profile.stripeConnectId);
    if (active) await markPayoutsReady(profile.stripeConnectId);
    return active;
  } catch (error) {
    console.error("[payouts-ready] Could not check Stripe account:", error);
    return true;
  }
}
