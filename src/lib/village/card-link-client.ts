// Signed comms -> Village call for a plan's save-a-card link.
// Village owns cards, consent and autopay state, and writes the text that
// carries the link; comms only asks for it and delivers it. Comms never
// writes autopay state, including through public-write.ts.

import { env } from "@/lib/env";
import { logger } from "@/lib/logger";
import { buildVillageBodyHmacHeaders } from "@/lib/village/body-hmac";
import { villageOwnerBaseUrl } from "@/lib/village/owner-base-url";

export type PlanCardLinkResult =
  | { ok: true; available: true; url: string; smsBody: string; cardRequired: boolean }
  /** Village won't make a link (Free plan, Stripe not set up, plan ended). */
  | { ok: true; available: false; reason: string; message: string }
  | { ok: false; error: string };

/** Ask Village for the card link for one of this provider's plans. */
export async function requestPlanCardLink(input: {
  providerProfileId: string;
  serviceAgreementId: string;
}): Promise<PlanCardLinkResult> {
  const secret = env.COMMS_INTERNAL_SECRET?.trim();
  if (!secret || secret.length < 32) {
    logger.error("village_card_link.not_configured", { missing: "COMMS_INTERNAL_SECRET" });
    return { ok: false, error: "Village card links are not configured" };
  }
  const rawBody = JSON.stringify(input);
  let response: Response;
  try {
    response = await fetch(`${villageOwnerBaseUrl()}/api/internal/comms/card-links`, {
      method: "POST",
      headers: { "content-type": "application/json", ...buildVillageBodyHmacHeaders(secret, rawBody) },
      body: rawBody,
      cache: "no-store",
      signal: AbortSignal.timeout(15_000),
    });
  } catch (err) {
    logger.warn("village_card_link.unreachable", { err: String(err) });
    return { ok: false, error: "Village is not answering right now" };
  }
  const json = (await response.json().catch(() => null)) as Record<string, unknown> | null;
  if (!response.ok || !json) {
    if (response.status === 401 || response.status === 403 || response.status === 503) {
      logger.error("village_card_link.rejected", { status: response.status });
    }
    return { ok: false, error: "Village could not make a card link right now" };
  }
  if (json.available === true && typeof json.url === "string" && typeof json.smsBody === "string") {
    return {
      ok: true,
      available: true,
      url: json.url,
      smsBody: json.smsBody,
      cardRequired: json.cardRequired === true,
    };
  }
  return {
    ok: true,
    available: false,
    reason: typeof json.reason === "string" ? json.reason : "unavailable",
    message: typeof json.message === "string" ? json.message : "No card link right now.",
  };
}
