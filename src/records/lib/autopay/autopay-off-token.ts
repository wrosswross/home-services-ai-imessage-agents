import "server-only";

import { createHmac, timingSafeEqual } from "node:crypto";

import { getVillageCommsSharedSecret } from "@/records/lib/jobs/internal-secret";

/**
 * Public token for the "Turn off automatic payments" page. Counsel's terms
 * promise the homeowner can turn autopay off "anytime from the link in any
 * payment text", so this link is in every charge and receipt text and never
 * expires (a text from last spring must still work). It only ever turns
 * autopay off, which can't cost the homeowner money, and it is signed under
 * its own domain prefix so it can never pass as a card link or any other token.
 *   version(1) | customerId(16) | serviceAgreementId(16) . 128-bit HMAC
 */

const VERSION = 1;
const DOMAIN = "village-autopay-off.";
const PAYLOAD_BYTES = 1 + 16 + 16;
const SIGNATURE_BYTES = 16;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type AutopayOffClaims = { customerId: string; serviceAgreementId: string };

function sign(secret: string, payload: string): string {
  return createHmac("sha256", secret)
    .update(`${DOMAIN}${payload}`)
    .digest()
    .subarray(0, SIGNATURE_BYTES)
    .toString("base64url");
}

/** Null when the signing secret is not configured. */
export function issueAutopayOffToken(input: AutopayOffClaims): string | null {
  const secret = getVillageCommsSharedSecret();
  if (!secret) return null;
  if (!UUID.test(input.customerId) || !UUID.test(input.serviceAgreementId)) {
    throw new Error("Autopay off link ids must be UUIDs");
  }
  const bytes = Buffer.alloc(PAYLOAD_BYTES);
  bytes.writeUInt8(VERSION, 0);
  Buffer.from(input.customerId.replace(/-/g, ""), "hex").copy(bytes, 1);
  Buffer.from(input.serviceAgreementId.replace(/-/g, ""), "hex").copy(bytes, 17);
  const payload = bytes.toString("base64url");
  return `${payload}.${sign(secret, payload)}`;
}

function bytesToUuid(bytes: Buffer): string {
  const hex = bytes.toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export function verifyAutopayOffToken(token: string): AutopayOffClaims | null {
  const secret = getVillageCommsSharedSecret();
  if (!secret) return null;
  const [payload, signature, extra] = token.trim().split(".");
  if (!payload || !signature || extra !== undefined) return null;
  const expected = Buffer.from(sign(secret, payload));
  const given = Buffer.from(signature);
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) return null;
  const bytes = Buffer.from(payload, "base64url");
  if (bytes.length !== PAYLOAD_BYTES || bytes.readUInt8(0) !== VERSION) return null;
  return {
    customerId: bytesToUuid(bytes.subarray(1, 17)),
    serviceAgreementId: bytesToUuid(bytes.subarray(17, 33)),
  };
}
