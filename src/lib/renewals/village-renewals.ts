// Signed comms -> Village calls for plan renewals.
//
// Village owns every renewal and plan write: the review, the asks' rows, a
// yes moving the plan into the new season, price history and any new card
// authorization. Comms only reads the review, starts it on the owner's word,
// and reports what a customer answered. It never writes plan or payment state.

import { env } from "@/lib/env";
import { logger } from "@/lib/logger";
import type { RenewalReview } from "@/lib/tools/shared/card-payload";
import { buildVillageBodyHmacHeaders } from "@/lib/village/body-hmac";
import { villageOwnerBaseUrl } from "@/lib/village/owner-base-url";

export type VillageRenewalError = { ok: false; status: number; error: string };

export type RenewalHoldReason = "owes_money" | "selling" | "owner" | "no_phone";

export type VillageRenewalPreview = {
  ok: true;
  seasonYear: number | null;
  priceMode: "keep" | "raise" | "set";
  raisePercent: number;
  planCount: number;
  totalCents: number;
  code: string;
  groups: Array<{ key: string; title: string; count: number; oldPriceCents: number; newPriceCents: number }>;
  heldBack: Array<{ agreementId: string; customerName: string; reason: RenewalHoldReason; owedCents: number }>;
  reminderLabel: string | null;
  respondByLabel: string | null;
  sampleText: string | null;
};

export type VillageRenewalStart = {
  ok: true;
  asked: number;
  heldBack: number;
  tooLate: number;
  noticeAt: string | null;
  queued: boolean;
};

export type RenewalAnswerResult =
  | {
      ok: true;
      answer: "yes";
      seasonYear: number;
      firstVisitAt: string | null;
      newPriceCents: number;
      oldPriceCents: number;
      reauthorized: boolean;
      /** The new terms couldn't be filled in; Village turned autopay off for the plan. */
      autopayTurnedOff: boolean;
      alreadyRecorded: boolean;
    }
  | { ok: true; answer: "no"; cancelledVisits: number; alreadyRecorded: boolean }
  | { ok: true; answer: "change"; alreadyRecorded: boolean };

export type RenewalSwitch = { frequency: "weekly" | "monthly"; interval: number };

/** Why a no: the plan's end reason in Village. */
export const RENEWAL_NO_REASONS = ["customer_moved", "price", "quality", "other"] as const;
export type RenewalNoReason = (typeof RENEWAL_NO_REASONS)[number];

function sharedSecret(): string | null {
  const secret = env.COMMS_INTERNAL_SECRET?.trim();
  return secret && secret.length >= 32 ? secret : null;
}

async function callVillage(
  path: string,
  body: Record<string, unknown>,
): Promise<{ ok: true; json: Record<string, unknown> } | VillageRenewalError> {
  const secret = sharedSecret();
  if (!secret) return { ok: false, status: 503, error: "Village renewals API is not configured" };
  const rawBody = JSON.stringify(body);
  let response: Response;
  try {
    response = await fetch(`${villageOwnerBaseUrl()}${path}`, {
      method: "POST",
      headers: { "content-type": "application/json", ...buildVillageBodyHmacHeaders(secret, rawBody) },
      body: rawBody,
      cache: "no-store",
    });
  } catch (err) {
    logger.warn("village_renewals.unavailable", {
      path,
      err: err instanceof Error ? err.message : String(err),
    });
    return { ok: false, status: 502, error: "Village renewals API is unavailable" };
  }
  const json = (await response.json().catch(() => null)) as Record<string, unknown> | null;
  if (!response.ok || !json) {
    return {
      ok: false,
      status: response.status,
      error: typeof json?.error === "string" ? json.error : "Village could not do that",
    };
  }
  return { ok: true, json };
}

/** The owner's choices, in the shape Village's review takes. */
export function reviewBody(review: RenewalReview): Record<string, unknown> {
  return {
    priceMode: review.priceMode,
    ...(review.raisePercent != null ? { raisePercent: review.raisePercent } : {}),
    ...(review.prices?.length
      ? { setPrices: Object.fromEntries(review.prices.map((p) => [p.key, p.cents])) }
      : {}),
    ...(review.holds?.length
      ? { holds: Object.fromEntries(review.holds.map((h) => [h.agreementId, h.reason])) }
      : {}),
  };
}

export async function previewVillageRenewals(
  providerProfileId: string,
  review: RenewalReview,
): Promise<VillageRenewalPreview | VillageRenewalError> {
  const res = await callVillage("/api/internal/comms/renewals", {
    op: "preview",
    providerProfileId,
    ...reviewBody(review),
  });
  if (!res.ok) return res;
  if (typeof res.json.code !== "string" || !Array.isArray(res.json.groups)) {
    return { ok: false, status: 502, error: "Village returned an unexpected answer" };
  }
  return { ok: true, ...(res.json as Omit<VillageRenewalPreview, "ok">) };
}

export async function startVillageRenewals(
  providerProfileId: string,
  review: RenewalReview,
  code: string,
): Promise<VillageRenewalStart | VillageRenewalError> {
  const res = await callVillage("/api/internal/comms/renewals", {
    op: "start",
    providerProfileId,
    code,
    ...reviewBody(review),
  });
  if (!res.ok) return res;
  if (typeof res.json.asked !== "number") {
    return { ok: false, status: 502, error: "Village returned an unexpected answer" };
  }
  return { ok: true, ...(res.json as Omit<VillageRenewalStart, "ok">) };
}

/**
 * Record an answer. source "customer": what the customer said (only their yes
 * renews). source "owner": the owner's End plan (answer "no" only; Village
 * refuses an owner's yes).
 */
export async function answerVillageRenewal(input: {
  providerProfileId: string;
  renewalId: string;
  answer: "yes" | "no" | "change";
  source: "customer" | "owner";
  reason?: RenewalNoReason;
  note?: string;
}): Promise<RenewalAnswerResult | VillageRenewalError> {
  const res = await callVillage("/api/internal/renewals/respond", {
    action: "answer",
    providerProfileId: input.providerProfileId,
    renewalId: input.renewalId,
    answer: input.answer,
    source: input.source,
    ...(input.reason ? { reason: input.reason } : {}),
    ...(input.note ? { note: input.note.slice(0, 500) } : {}),
  });
  if (!res.ok) return res;
  return res.json as RenewalAnswerResult;
}

/**
 * Reopen the ask at a price (and cadence) the owner offers. Nothing renews
 * until the customer says yes to it.
 */
export async function offerVillageRenewalPrice(input: {
  providerProfileId: string;
  renewalId: string;
  priceCents: number;
  change?: RenewalSwitch | null;
  /** The deadline the offer text already named. */
  respondBy?: Date | null;
}): Promise<{ ok: true; respondBy: string | null; firstVisitAt: string | null } | VillageRenewalError> {
  const res = await callVillage("/api/internal/renewals/respond", {
    action: "offer_price",
    providerProfileId: input.providerProfileId,
    renewalId: input.renewalId,
    priceCents: input.priceCents,
    ...(input.change ? { change: input.change } : {}),
    ...(input.respondBy ? { respondBy: input.respondBy.toISOString() } : {}),
  });
  if (!res.ok) return res;
  return {
    ok: true,
    respondBy: typeof res.json.respondBy === "string" ? res.json.respondBy : null,
    firstVisitAt: typeof res.json.firstVisitAt === "string" ? res.json.firstVisitAt : null,
  };
}
