// Shared HMAC scheme for server-to-server calls between Village and the messaging side.
// Village BFF signs forwarded inbox requests; comms may also sign reverse calls
// (e.g. receipt upload) with the same secret so Village can trust tenantId.
//
// The same signing logic lives on the messaging side at
// src/lib/inbox/internal-signature.ts. Keep the two in sync.

import { createHmac, timingSafeEqual } from "node:crypto";

export const INTERNAL_SIGNATURE_MAX_SKEW_MS = 5 * 60 * 1000;

export const INTERNAL_TIMESTAMP_HEADER = "x-village-internal-timestamp";
export const INTERNAL_SIGNATURE_HEADER = "x-village-internal-signature";
export const INTERNAL_TENANT_HEADER = "x-village-tenant-id";

/**
 * Deterministic signature over "{timestamp}.{tenantId}". Hex-encoded so it is
 * safe to send as a header value.
 */
export function computeInternalSignature(
  secret: string,
  timestamp: string,
  tenantId: string,
): string {
  return createHmac("sha256", secret).update(`${timestamp}.${tenantId}`).digest("hex");
}

/**
 * Builds the set of headers the BFF attaches to a forwarded inbox request so
 * the comms app can verify it and trust the tenant id.
 */
export function buildInternalSignatureHeaders(
  secret: string,
  tenantId: string,
  now: number = Date.now(),
): Record<string, string> {
  const timestamp = String(now);
  return {
    [INTERNAL_TENANT_HEADER]: tenantId,
    [INTERNAL_TIMESTAMP_HEADER]: timestamp,
    [INTERNAL_SIGNATURE_HEADER]: computeInternalSignature(secret, timestamp, tenantId),
  };
}

/**
 * Constant-time verification of an internal signed request (comms → Village).
 */
export function verifyInternalSignature(params: {
  secret: string;
  timestamp: string | null;
  signature: string | null;
  tenantId: string | null;
  now?: number;
}): boolean {
  const { secret, timestamp, signature, tenantId } = params;
  if (!timestamp || !signature || !tenantId) return false;

  const ts = Number(timestamp);
  if (!Number.isFinite(ts)) return false;

  const now = params.now ?? Date.now();
  if (Math.abs(now - ts) > INTERNAL_SIGNATURE_MAX_SKEW_MS) return false;

  const expected = computeInternalSignature(secret, timestamp, tenantId);
  const expectedBuf = Buffer.from(expected, "hex");
  const providedBuf = Buffer.from(signature, "hex");
  if (expectedBuf.length !== providedBuf.length) return false;

  return timingSafeEqual(expectedBuf, providedBuf);
}
