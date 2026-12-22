import { createHmac, timingSafeEqual } from "node:crypto";

/**
 * Comms → Village mutation HMAC. Distinct from inbox tenant signatures
 * (`x-village-internal-*`). Canonical payload: `${timestamp}.${rawRequestBody}`.
 */
export const VILLAGE_TIMESTAMP_HEADER = "x-village-timestamp";
export const VILLAGE_SIGNATURE_HEADER = "x-village-signature";
export const VILLAGE_HMAC_MAX_SKEW_MS = 5 * 60 * 1000;

export function computeVillageBodyHmac(
  secret: string,
  timestamp: string,
  rawBody: string,
): string {
  return createHmac("sha256", secret)
    .update(`${timestamp}.${rawBody}`)
    .digest("hex");
}

export function buildVillageBodyHmacHeaders(
  secret: string,
  rawBody: string,
  now: number = Date.now(),
): Record<string, string> {
  const timestamp = String(now);
  return {
    [VILLAGE_TIMESTAMP_HEADER]: timestamp,
    [VILLAGE_SIGNATURE_HEADER]: computeVillageBodyHmac(secret, timestamp, rawBody),
  };
}

export function verifyVillageBodyHmac(params: {
  secret: string;
  timestamp: string | null;
  signature: string | null;
  rawBody: string;
  now?: number;
}): boolean {
  const { secret, timestamp, signature, rawBody } = params;
  if (!timestamp || !signature) return false;
  if (!/^\d+$/.test(timestamp)) return false;

  const ts = Number(timestamp);
  if (!Number.isFinite(ts)) return false;

  const now = params.now ?? Date.now();
  if (Math.abs(now - ts) > VILLAGE_HMAC_MAX_SKEW_MS) return false;

  const expected = computeVillageBodyHmac(secret, timestamp, rawBody);
  try {
    const expectedBuf = Buffer.from(expected, "hex");
    const providedBuf = Buffer.from(signature.toLowerCase(), "hex");
    if (expectedBuf.length !== providedBuf.length) return false;
    return timingSafeEqual(expectedBuf, providedBuf);
  } catch {
    return false;
  }
}
