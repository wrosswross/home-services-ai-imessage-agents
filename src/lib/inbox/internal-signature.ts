// Shared HMAC scheme for server-to-server inbox calls from the records side
// BFF. The village app signs each forwarded inbox request; comms verifies it
// here so it can trust the forwarded tenant id without a full provider session.
//
// The exact same signing logic lives on the records side at
// src/records/lib/comms/internal-signature.ts. Keep the two in sync.

import { createHmac, timingSafeEqual } from "node:crypto";

// Requests older than this are rejected to bound replay risk.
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
  return createHmac("sha256", secret)
    .update(`${timestamp}.${tenantId}`)
    .digest("hex");
}

/**
 * Builds the set of headers for a reverse call (comms → Village) so Village
 * can verify and trust the tenant id (e.g. receipt upload).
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
    [INTERNAL_SIGNATURE_HEADER]: computeInternalSignature(
      secret,
      timestamp,
      tenantId,
    ),
  };
}

/**
 * Constant-time verification of a forwarded inbox request. Returns true only
 * when the timestamp is fresh and the signature matches the expected HMAC.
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

  // timingSafeEqual throws if the buffers differ in length, so guard first.
  const expectedBuf = Buffer.from(expected, "hex");
  const providedBuf = Buffer.from(signature, "hex");
  if (expectedBuf.length !== providedBuf.length) return false;

  return timingSafeEqual(expectedBuf, providedBuf);
}
