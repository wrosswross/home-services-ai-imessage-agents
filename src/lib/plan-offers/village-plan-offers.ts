// Signed comms -> Village call for Vinny's plan offer after a one-time job
//. Village decides whether there is a plan to offer
// and makes the sign-up page; comms asks the question and texts the link.
// Comms never writes plan or payment state.

import { z } from "zod";

import { env } from "@/lib/env";
import { logger } from "@/lib/logger";
import { buildVillageBodyHmacHeaders } from "@/lib/village/body-hmac";
import { villageOwnerBaseUrl } from "@/lib/village/owner-base-url";

const availableSchema = z.object({
  available: z.literal(true),
  url: z.string().url(),
  offer: z.object({
    frequency: z.enum(["weekly", "every_2_weeks", "every_3_weeks", "every_4_weeks", "monthly"]),
    pricePerVisitCents: z.number().int().positive(),
    seasonStartMonth: z.number().int().min(1).max(12).nullable(),
    seasonEndMonth: z.number().int().min(1).max(12).nullable(),
  }),
  serviceName: z.string().min(1),
  streetWeekday: z.number().int().min(0).max(6).nullable(),
  nextSeason: z.boolean(),
  cardAvailable: z.boolean(),
  businessName: z.string().min(1),
  customerId: z.string().uuid(),
  customerFirstName: z.string(),
  customerPhone: z.string().nullable(),
});

export type VillagePlanOffer = z.infer<typeof availableSchema>;

export type VillagePlanOfferResult =
  | { ok: true; offer: VillagePlanOffer }
  | { ok: true; offer: null; reason: string }
  | { ok: false; error: string };

export async function requestPlanOfferAfterJob(input: {
  providerProfileId: string;
  bookingId: string;
}): Promise<VillagePlanOfferResult> {
  const secret = env.COMMS_INTERNAL_SECRET?.trim();
  if (!secret || secret.length < 32) {
    logger.error("village_plan_offer.not_configured", { missing: "COMMS_INTERNAL_SECRET" });
    return { ok: false, error: "not_configured" };
  }
  const rawBody = JSON.stringify(input);
  let response: Response;
  try {
    response = await fetch(`${villageOwnerBaseUrl()}/api/internal/comms/plan-offers`, {
      method: "POST",
      headers: { "content-type": "application/json", ...buildVillageBodyHmacHeaders(secret, rawBody) },
      body: rawBody,
      cache: "no-store",
      signal: AbortSignal.timeout(15_000),
    });
  } catch (err) {
    logger.warn("village_plan_offer.unreachable", { err: String(err) });
    return { ok: false, error: "unreachable" };
  }
  const json = (await response.json().catch(() => null)) as Record<string, unknown> | null;
  if (response.status === 404) return { ok: true, offer: null, reason: "not_found" };
  if (!response.ok || !json) {
    logger.warn("village_plan_offer.rejected", { status: response.status });
    return { ok: false, error: `status_${response.status}` };
  }
  if (json.available !== true) {
    return { ok: true, offer: null, reason: typeof json.reason === "string" ? json.reason : "unavailable" };
  }
  const parsed = availableSchema.safeParse(json);
  if (!parsed.success) {
    logger.warn("village_plan_offer.bad_shape", { issue: parsed.error.issues[0]?.message });
    return { ok: false, error: "bad_shape" };
  }
  return { ok: true, offer: parsed.data };
}
