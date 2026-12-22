// Shared plumbing for the records routes the messaging side calls:
// header-signed tenant auth, Idempotency-Key replay, and the contractVersion
// envelope every response carries. The messaging side mirrors these shapes in
// src/lib/village/records-client.ts.
import "server-only";
import { NextResponse, type NextRequest } from "next/server";

import {
  INTERNAL_SIGNATURE_HEADER,
  INTERNAL_TENANT_HEADER,
  INTERNAL_TIMESTAMP_HEADER,
  verifyInternalSignature,
} from "@/records/lib/comms/internal-signature";
import { completeKey, releaseKey, reserveKey } from "@/records/lib/idempotency/reserve-key";
import { getVillageCommsSharedSecret } from "@/records/lib/jobs/internal-secret";
import { prisma } from "@/records/lib/prisma";
import type { RouteResult } from "@/records/lib/server/route-result";

export const CONTRACT_VERSION = 1 as const;

/** draftedVia on rows Vinny writes: a provider-only label, never shown to customers. */
export const DRAFTED_VIA_VINNY = "Vinny";

export const IDEMPOTENCY_KEY_HEADER = "idempotency-key";
export const IDEMPOTENT_REPLAY_HEADER = "idempotent-replay";
const MAX_IDEMPOTENCY_KEY_LENGTH = 100;

export type InternalTenant = {
  providerProfileId: string;
  userId: string;
  timezone: string | null;
};

export type ContractErrorCode =
  | "not_configured"
  | "unauthorized"
  | "invalid"
  | "not_found"
  | "idempotency_key_required"
  | "in_progress"
  | "possible_duplicate"
  | "needs_confirmation"
  | "needs_choice"
  | "fixed_time_locked"
  | "unsupported"
  | "plan_limit"
  | "failed";

/** Every response body: `{ contractVersion: 1, ok, ... }`. */
export function contractResult(
  body: Record<string, unknown>,
  status = 200,
): RouteResult<Record<string, unknown>> {
  return {
    status,
    body: {
      contractVersion: CONTRACT_VERSION,
      ok: status >= 200 && status < 300,
      ...body,
    },
  };
}

export function contractError(
  code: ContractErrorCode,
  error: string,
  status: number,
  extra: Record<string, unknown> = {},
): RouteResult<Record<string, unknown>> {
  return contractResult({ code, error, ...extra }, status);
}

export function toResponse(result: RouteResult, headers?: Record<string, string>): NextResponse {
  return NextResponse.json(result.body, { status: result.status, headers });
}

/**
 * Verify the {timestamp}.{tenantId} HMAC and load the tenant. The tenant
 * id is a ProviderProfile id; the owner's user id comes from it, never from
 * the request.
 */
export async function authorizeInternalRequest(
  request: NextRequest,
): Promise<{ ok: true; tenant: InternalTenant } | { ok: false; response: NextResponse }> {
  const secret = getVillageCommsSharedSecret();
  if (!secret) {
    return {
      ok: false,
      response: toResponse(
        contractError("not_configured", "Internal records API is not configured", 503),
      ),
    };
  }

  const tenantId = request.headers.get(INTERNAL_TENANT_HEADER);
  const valid = verifyInternalSignature({
    secret,
    timestamp: request.headers.get(INTERNAL_TIMESTAMP_HEADER),
    signature: request.headers.get(INTERNAL_SIGNATURE_HEADER),
    tenantId,
  });
  if (!valid || !tenantId) {
    return { ok: false, response: toResponse(contractError("unauthorized", "Unauthorized", 401)) };
  }

  const profile = await prisma.providerProfile.findUnique({
    where: { id: tenantId },
    select: { id: true, userId: true, timezone: true },
  });
  if (!profile) {
    return {
      ok: false,
      response: toResponse(contractError("not_found", "Provider not found", 404)),
    };
  }

  return {
    ok: true,
    tenant: { providerProfileId: profile.id, userId: profile.userId, timezone: profile.timezone },
  };
}

export async function readJsonBody(request: NextRequest): Promise<unknown> {
  return request.json().catch(() => null);
}

/** First zod issue as "path: message", for a 400 the agent can act on. */
export function firstIssue(
  issues: ReadonlyArray<{ path: PropertyKey[]; message: string }>,
): string {
  const issue = issues[0];
  if (!issue) return "Invalid input";
  return issue.path.length > 0
    ? `${issue.path.map(String).join(".")}: ${issue.message}`
    : issue.message;
}

type StoredResult = { status: number; body: Record<string, unknown> };

function isStoredResult(value: unknown): value is StoredResult {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as StoredResult).status === "number" &&
    typeof (value as StoredResult).body === "object"
  );
}

/**
 * Run a write once per Idempotency-Key. The key is reserved before the
 * work runs, so a concurrent retry gets 409 in_progress and a later retry
 * gets the first result back (with `Idempotent-Replay: true`). Only
 * successful results are stored; a 4xx or a throw frees the key so the agent
 * can correct the request and try again with the same key.
 */
export async function runIdempotent(
  request: NextRequest,
  args: { tenant: InternalTenant; scope: string; required?: boolean },
  run: () => Promise<RouteResult>,
): Promise<NextResponse> {
  const key = request.headers.get(IDEMPOTENCY_KEY_HEADER)?.trim() || null;
  if (!key) {
    if (args.required === false) return toResponse(await run());
    return toResponse(
      contractError("idempotency_key_required", "Send an Idempotency-Key header", 400),
    );
  }
  if (key.length > MAX_IDEMPOTENCY_KEY_LENGTH) {
    return toResponse(
      contractError(
        "invalid",
        `Idempotency-Key must be ${MAX_IDEMPOTENCY_KEY_LENGTH} characters or fewer`,
        400,
      ),
    );
  }

  const ref = {
    providerProfileId: args.tenant.providerProfileId,
    toolName: `internal-comms:${args.scope}`,
    key,
  };
  const reservation = await reserveKey(ref);
  if (!reservation.reserved) {
    if (isStoredResult(reservation.result)) {
      return toResponse(reservation.result, { [IDEMPOTENT_REPLAY_HEADER]: "true" });
    }
    return toResponse(
      contractError("in_progress", "A request with this Idempotency-Key is still running", 409),
    );
  }

  let result: RouteResult;
  try {
    result = await run();
  } catch (err) {
    await releaseKey(ref);
    throw err;
  }

  if (result.status >= 200 && result.status < 300) {
    await completeKey(ref, { status: result.status, body: result.body });
  } else {
    await releaseKey(ref);
  }
  return toResponse(result);
}
