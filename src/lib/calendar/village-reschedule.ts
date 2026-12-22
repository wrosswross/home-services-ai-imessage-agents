/**
 * Signed comms → Village calls for JobDay reschedule drafts and decisions.
 * Uses the body HMAC (`x-village-timestamp` / `x-village-signature`), not the
 * inbox tenant signature. Draft text is never placed in a URL.
 */

import { env } from "@/lib/env";
import { logger } from "@/lib/logger";
import { buildVillageBodyHmacHeaders } from "@/lib/village/body-hmac";

export type VillageRescheduleDraft = {
  requestId: string;
  draftText: string;
  jobDayId: string;
  status: string;
};

export type VillageRescheduleDecisionResult = {
  requestId: string;
  status: string;
  applied: boolean;
  replayed: boolean;
};

export type VillageRescheduleCallError = {
  ok: false;
  status: number;
  error: string;
};

function villageAppBaseUrl(): string | null {
  const raw = env.VILLAGE_APP_URL?.trim();
  if (!raw) return null;
  return raw.replace(/\/+$/, "");
}

function sharedSecret(): string | null {
  const secret = env.COMMS_INTERNAL_SECRET?.trim();
  return secret && secret.length >= 32 ? secret : null;
}

function villageNotConfigured(): VillageRescheduleCallError {
  return { ok: false, status: 503, error: "Village reschedule API is not configured" };
}

async function signedVillageFetch(
  path: string,
  init: { method: "POST"; rawBody: string },
): Promise<Response> {
  const secret = sharedSecret();
  const base = villageAppBaseUrl();
  if (!secret || !base) {
    throw new Error("village_reschedule_not_configured");
  }

  return fetch(`${base}${path}`, {
    method: init.method,
    headers: {
      "content-type": "application/json",
      ...buildVillageBodyHmacHeaders(secret, init.rawBody),
    },
    body: init.rawBody,
    cache: "no-store",
  });
}

/** Load the stored provider draft. Identity is HMAC-bound in the POST body. */
export async function fetchVillageRescheduleDraft(input: {
  providerProfileId: string;
  requestId: string;
}): Promise<VillageRescheduleDraft | VillageRescheduleCallError> {
  if (!sharedSecret() || !villageAppBaseUrl()) return villageNotConfigured();

  const rawBody = JSON.stringify({
    providerProfileId: input.providerProfileId,
    requestId: input.requestId,
  });

  let response: Response;
  try {
    // POST HMAC covers provider + request identity. Draft text stays in the Village JSON.
    response = await signedVillageFetch("/api/internal/comms/reschedule-draft", {
      method: "POST",
      rawBody,
    });
  } catch (err) {
    if (err instanceof Error && err.message === "village_reschedule_not_configured") {
      return villageNotConfigured();
    }
    logger.warn("village_reschedule.draft_unavailable", {
      requestId: input.requestId,
    });
    return { ok: false, status: 502, error: "Village draft API is unavailable" };
  }

  const json = (await response.json().catch(() => null)) as
    | VillageRescheduleDraft
    | { error?: string }
    | null;

  if (!response.ok || !json || !("draftText" in json) || !("requestId" in json)) {
    return {
      ok: false,
      status: response.status,
      error:
        json && "error" in json && typeof json.error === "string"
          ? json.error
          : "Village could not load the reschedule draft",
    };
  }

  return {
    requestId: json.requestId,
    draftText: json.draftText,
    jobDayId: json.jobDayId,
    status: json.status,
  };
}

export async function applyVillageRescheduleDecision(input: {
  providerProfileId: string;
  requestId: string;
  decision: "accepted" | "declined" | "needs_attention";
  idempotencyKey: string;
}): Promise<VillageRescheduleDecisionResult | VillageRescheduleCallError> {
  if (!sharedSecret() || !villageAppBaseUrl()) return villageNotConfigured();

  const rawBody = JSON.stringify({
    providerProfileId: input.providerProfileId,
    idempotencyKey: input.idempotencyKey,
    requestId: input.requestId,
    decision: input.decision,
  });

  let response: Response;
  try {
    response = await signedVillageFetch("/api/internal/comms/job-reschedule", {
      method: "POST",
      rawBody,
    });
  } catch (err) {
    if (err instanceof Error && err.message === "village_reschedule_not_configured") {
      return villageNotConfigured();
    }
    logger.warn("village_reschedule.decision_unavailable", {
      requestId: input.requestId,
      decision: input.decision,
    });
    return { ok: false, status: 502, error: "Village reschedule API is unavailable" };
  }

  const json = (await response.json().catch(() => null)) as
    | VillageRescheduleDecisionResult
    | { error?: string }
    | null;

  if (!response.ok || !json || !("requestId" in json) || !("status" in json)) {
    return {
      ok: false,
      status: response.status,
      error:
        json && "error" in json && typeof json.error === "string"
          ? json.error
          : "Village could not apply the reschedule decision",
    };
  }

  return {
    requestId: json.requestId,
    status: json.status,
    applied: json.applied === true,
    replayed: json.replayed === true,
  };
}

export function isVillageRescheduleError(
  value: VillageRescheduleDraft | VillageRescheduleDecisionResult | VillageRescheduleCallError,
): value is VillageRescheduleCallError {
  return "ok" in value && value.ok === false;
}
