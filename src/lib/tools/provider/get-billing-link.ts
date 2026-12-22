import { createTool } from "@inngest/agent-kit";
import { z } from "zod";

import { requireCtx } from "@/lib/context";
import { BILLING_LINK_ACTIONS, requestBillingLink } from "@/lib/village/billing-link-client";
import { usdLabel } from "@/lib/village/plan-prices";

/**
 * A texted billing link for the owner: upgrade, card update, or pay-per-task.
 * The link opens Stripe without a Village login, so it only ever goes to the
 * owner in their own thread, and only for the resolved tenant.
 */
export const getBillingLink = createTool({
  name: "get_billing_link",
  description:
    "Get a one-day link the owner taps to handle billing without logging in. " +
    "action: 'lite' or 'pro' to upgrade (also when they hit a Free limit on quotes, invoices, Vinny tasks, crew, review links or calendar invites, or ask how to upgrade or come back after canceling); " +
    "'update_card' when a payment failed or they want to change the card; " +
    "'usage_overage' when a Lite or Pro owner is out of included Vinny tasks and wants to keep going at $0.50 per task. " +
    "Call it only when the owner asks about upgrading or paying, or a limit just stopped something they asked for. Never repeat an offer they turned down. " +
    "Put the link on its own line with the price in the sentence before it.",
  parameters: z.object({
    action: z.enum(BILLING_LINK_ACTIONS),
  }),
  handler: async ({ action }, _opts): Promise<string> => {
    const ctx = requireCtx();
    // Owner only: a billing link must never reach a customer, crew member or
    // group thread. compose limits this to provider_dm + provider; fail closed.
    if (ctx.mode !== "provider_dm" || ctx.role !== "provider") {
      return "FAILED: billing links are only for the business owner in their own thread.";
    }

    const result = await requestBillingLink({ providerProfileId: ctx.tenantId, action });
    if (!result.ok) return `FAILED: ${result.error}. Tell the owner to try again in a few minutes.`;
    if (!result.available) {
      return `NO LINK. Current plan: ${result.currentPlan}. ${result.reason} Tell the owner this plainly.`;
    }

    const price =
      action === "pro"
        ? `Pro is ${usdLabel(result.proPriceCents)}/mo.`
        : action === "lite"
          ? `Lite is ${usdLabel(result.litePriceCents)}/mo.`
          : action === "usage_overage"
            ? "Each task past the included ones is $0.50 until credits reset; they pick a monthly limit on the page."
            : "The page opens their Stripe billing page to change the card.";
    return [
      `Link (works for 24 hours${action === "update_card" ? ", once" : ""}): ${result.url}`,
      `Current plan: ${result.currentPlan}. ${price}`,
      "Payment happens on Stripe's page; no Village login needed. Only send this link to the owner in this thread.",
    ].join("\n");
  },
});
