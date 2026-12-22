// Signed comms -> Village calls for the weekly route. Village
// owns every move: a customer's request for another day and the owner's call
// on it. Comms reports what the customer asked and what the owner decided,
// then texts the customer through the send gateway.

import { env } from "@/lib/env";
import { logger } from "@/lib/logger";
import { buildVillageBodyHmacHeaders } from "@/lib/village/body-hmac";
import { villageOwnerBaseUrl } from "@/lib/village/owner-base-url";

export type VillageRouteError = { ok: false; status: number; error: string };

type Facts = {
  visitId: string;
  customerName: string;
  requestedWeekday: number;
  currentWeekday: number;
  extraMinutes: number | null;
};

export type RouteRequestResult = { ok: true; status: "fit" | "open" | "unchanged" } & Facts;
export type RouteSettleResult = { ok: true; decision: "allow" | "keep"; alreadyDecided: boolean } & Facts;

const PATH = "/api/internal/comms/route-requests";

async function callVillage(
  body: Record<string, unknown>,
): Promise<{ ok: true; json: Record<string, unknown> } | VillageRouteError> {
  const secret = env.COMMS_INTERNAL_SECRET?.trim();
  if (!secret || secret.length < 32) {
    return { ok: false, status: 503, error: "Village route API is not configured" };
  }
  const rawBody = JSON.stringify(body);
  let response: Response;
  try {
    response = await fetch(`${villageOwnerBaseUrl()}${PATH}`, {
      method: "POST",
      headers: { "content-type": "application/json", ...buildVillageBodyHmacHeaders(secret, rawBody) },
      body: rawBody,
      cache: "no-store",
    });
  } catch (err) {
    logger.warn("village_route.unavailable", { err: err instanceof Error ? err.message : String(err) });
    return { ok: false, status: 502, error: "Village route API is unavailable" };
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

/** The customer asked for another day: Village moves it if it fits, else it waits on the owner. */
export async function requestVillageRouteDay(input: {
  providerProfileId: string;
  visitId: string;
  requestedWeekday: number;
}): Promise<RouteRequestResult | VillageRouteError> {
  const res = await callVillage({ action: "request", ...input });
  if (!res.ok) return res;
  if (typeof res.json.status !== "string") return { ok: false, status: 502, error: "Unexpected answer" };
  return res.json as unknown as RouteRequestResult;
}

/** The owner's call on an open request. */
export async function settleVillageRouteRequest(input: {
  providerProfileId: string;
  visitId: string;
  decision: "allow" | "keep";
}): Promise<RouteSettleResult | VillageRouteError> {
  const res = await callVillage({ action: "settle", ...input });
  if (!res.ok) return res;
  if (typeof res.json.decision !== "string") return { ok: false, status: 502, error: "Unexpected answer" };
  return res.json as unknown as RouteSettleResult;
}
