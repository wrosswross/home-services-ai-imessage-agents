// Blooio webhook signature verification.
//
// Actual format (verified against live webhooks):
//   Header: x-blooio-signature
//   Value:  t=<unix_seconds>,v1=<hmac_sha256_hex>
//   HMAC input: "${timestamp}.${rawBody}"
//   Replay window: 300 seconds
//
// Dev bypass: in non-production, the literal string "dev-bypass" is accepted
// so the simulator can POST without computing a real signature.

import crypto from "node:crypto";
import { devWebhookBypassAllowed } from "@/lib/channels/dev-bypass";
import { env } from "@/lib/env";

/**
 * Returns true if the signature header is valid for the given raw body.
 * Returns false on any mismatch, missing header, or replay-window violation.
 *
 * A missing webhook secret also returns false, so an unconfigured deployment
 * rejects every webhook.
 */
export function verifyBlooioSignature(
  rawBody: string,
  signatureHeader: string | null,
): boolean {
  if (!signatureHeader) return false;

  // Dev bypass for simulator Real mode.
  if (devWebhookBypassAllowed() && signatureHeader === "dev-bypass") {
    return true;
  }

  // Use the full secret as-is. Blooio signs with the complete string including
  // any "whsec_" prefix. Confirmed via HMAC comparison against live payloads.
  const secret = env.BLOOIO_WEBHOOK_SECRET;
  if (!secret) return false;

  // Parse "t=<ts>,v1=<sig>": fields are comma-separated.
  const parts = signatureHeader.split(",");
  const tPart = parts.find((p) => p.startsWith("t="));
  const sigPart = parts.find((p) => p.startsWith("v1="));

  if (!tPart || !sigPart) return false;

  const timestamp = tPart.slice(2);
  const providedSig = sigPart.slice(3);

  const ts = Number(timestamp);
  if (!Number.isFinite(ts) || ts <= 0) return false;

  // Replay protection: reject if timestamp is more than 5 minutes old or future.
  const nowSec = Math.floor(Date.now() / 1000);
  if (Math.abs(nowSec - ts) > 300) return false;

  // Compute expected HMAC over "${timestamp}.${rawBody}".
  const expected = crypto
    .createHmac("sha256", secret)
    .update(`${timestamp}.${rawBody}`)
    .digest("hex");

  const expectedBuf = Buffer.from(expected, "hex");
  const providedBuf = Buffer.from(providedSig, "hex");

  // Length mismatch means tampered: return false before timingSafeEqual.
  if (expectedBuf.length !== providedBuf.length) return false;

  return crypto.timingSafeEqual(expectedBuf, providedBuf);
}
