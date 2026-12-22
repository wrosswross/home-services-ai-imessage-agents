// Signed comms -> Village call for an owner's billing link (upgrade to Lite or
// Pro, update the card, approve usage past the included tasks). Village owns
// plans and Stripe, so comms only asks for a link for the resolved owner.

import { env } from "@/lib/env";
import { logger } from "@/lib/logger";
import { buildVillageBodyHmacHeaders } from "@/lib/village/body-hmac";
import { villageOwnerBaseUrl } from "@/lib/village/owner-base-url";
import { LITE_PRICE_CENTS, PRO_PRICE_CENTS } from "@/lib/village/plan-prices";

export const BILLING_LINK_ACTIONS = ["lite", "pro", "update_card", "usage_overage"] as const;
export type BillingLinkAction = (typeof BILLING_LINK_ACTIONS)[number];

export type BillingLinkResult =
  | {
      ok: true;
      available: true;
      url: string;
      expiresAt: string;
      currentPlan: string;
      litePriceCents: number;
      proPriceCents: number;
    }
  /** Village won't make a link that can't help (already on it, beta, Apple). */
  | { ok: true; available: false; currentPlan: string; reason: string }
  | { ok: false; error: string };

/** Ask Village for a one-day billing link for this owner. */
export async function requestBillingLink(input: {
  providerProfileId: string;
  action: BillingLinkAction;
}): Promise<BillingLinkResult> {
  const secret = env.COMMS_INTERNAL_SECRET?.trim();
  if (!secret || secret.length < 32) {
    logger.error("village_billing_link.not_configured", { missing: "COMMS_INTERNAL_SECRET" });
    return { ok: false, error: "Village billing links are not configured" };
  }
  const rawBody = JSON.stringify(input);
  let response: Response;
  try {
    response = await fetch(`${villageOwnerBaseUrl()}/api/internal/comms/billing-links`, {
      method: "POST",
      headers: { "content-type": "application/json", ...buildVillageBodyHmacHeaders(secret, rawBody) },
      body: rawBody,
      cache: "no-store",
      signal: AbortSignal.timeout(15_000),
    });
  } catch (err) {
    logger.warn("village_billing_link.unreachable", { err: String(err) });
    return { ok: false, error: "Village is not answering right now" };
  }
  const json = (await response.json().catch(() => null)) as Record<string, unknown> | null;
  if (!response.ok || !json) {
    if (response.status === 401 || response.status === 403 || response.status === 503) {
      logger.error("village_billing_link.rejected", { status: response.status });
    }
    return { ok: false, error: "Village could not make a billing link right now" };
  }
  const currentPlan = typeof json.currentPlan === "string" ? json.currentPlan : "unknown";
  if (json.available === true && typeof json.url === "string") {
    return {
      ok: true,
      available: true,
      url: json.url,
      expiresAt: typeof json.expiresAt === "string" ? json.expiresAt : "",
      currentPlan,
      litePriceCents: typeof json.litePriceCents === "number" ? json.litePriceCents : LITE_PRICE_CENTS,
      proPriceCents: typeof json.proPriceCents === "number" ? json.proPriceCents : PRO_PRICE_CENTS,
    };
  }
  return {
    ok: true,
    available: false,
    currentPlan,
    reason: typeof json.reason === "string" ? json.reason : "No link is needed.",
  };
}
