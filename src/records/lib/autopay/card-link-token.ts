import "server-only";

import { createHmac, timingSafeEqual } from "node:crypto";

import type { PaymentAuthorizationChannel } from "@/records/db/client";

import { getVillageCommsSharedSecret } from "@/records/lib/jobs/internal-secret";

/**
 * Public token for the "Save a card" page, texted to a homeowner.
 *
 * Signed instead of stored so this slice needs no migration (the invoice and
 * quote pages keep an opaque token column; a card link has no row of its own
 * until the homeowner taps Save, which writes a PaymentAuthorization).
 * Packed as bytes so the texted URL stays short:
 *   version(1) | customerId(16) | serviceAgreementId(16) | exp seconds(4) | channel(1)
 * then "." and a 128-bit HMAC. Version 1 tokens
 * still verify, as channel card_page. The channel rides in the signed part so
 * the consent record says where the homeowner agreed (texted link, a yes on a
 * quote, at the door) without trusting anything the page posts. Signed with the comms secret under its own
 * domain prefix so it can never pass as a plan token or any other token.
 */

export const CARD_LINK_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const VERSION_1 = 1;
const VERSION = 2;
const DOMAIN = "village-autopay-card-link.";
const V1_PAYLOAD_BYTES = 1 + 16 + 16 + 4;
const PAYLOAD_BYTES = V1_PAYLOAD_BYTES + 1;

/**
 * Channels a card link can carry. A texted renewal yes (text_reply) never
 * opens the card page: its consent is recorded from the reply itself.
 */
export type CardLinkChannel = Exclude<PaymentAuthorizationChannel, "text_reply">;

// Byte codes for the channel. Append only: a code is never reused.
const CHANNEL_CODES: Record<CardLinkChannel, number> = {
  card_page: 1,
  quote_acceptance: 2,
  in_person: 3,
};
const CHANNEL_BY_CODE = new Map<number, CardLinkChannel>(
  Object.entries(CHANNEL_CODES).map(([channel, code]) => [code, channel as CardLinkChannel]),
);
const SIGNATURE_BYTES = 16;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type CardLinkClaims = {
  customerId: string;
  serviceAgreementId: string;
  /** Where the homeowner is agreeing; stored on PaymentAuthorization.channel. */
  channel: CardLinkChannel;
  expiresAt: Date;
};

function uuidToBytes(id: string): Buffer {
  return Buffer.from(id.replace(/-/g, ""), "hex");
}

function bytesToUuid(bytes: Buffer): string {
  const hex = bytes.toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function sign(secret: string, payload: string): string {
  return createHmac("sha256", secret)
    .update(`${DOMAIN}${payload}`)
    .digest()
    .subarray(0, SIGNATURE_BYTES)
    .toString("base64url");
}

/** Null when the signing secret is not configured. */
export function issueCardLinkToken(
  input: {
    customerId: string;
    serviceAgreementId: string;
    /** Defaults to card_page (a texted link). */
    channel?: CardLinkChannel;
  },
  now = Date.now(),
): { token: string; expiresAt: Date } | null {
  const secret = getVillageCommsSharedSecret();
  if (!secret) return null;
  if (!UUID.test(input.customerId) || !UUID.test(input.serviceAgreementId)) {
    throw new Error("Card link ids must be UUIDs");
  }
  const expSeconds = Math.floor((now + CARD_LINK_TTL_MS) / 1000);
  const bytes = Buffer.alloc(PAYLOAD_BYTES);
  bytes.writeUInt8(VERSION, 0);
  uuidToBytes(input.customerId).copy(bytes, 1);
  uuidToBytes(input.serviceAgreementId).copy(bytes, 17);
  bytes.writeUInt32BE(expSeconds, 33);
  bytes.writeUInt8(CHANNEL_CODES[input.channel ?? "card_page"], 37);
  const payload = bytes.toString("base64url");
  return { token: `${payload}.${sign(secret, payload)}`, expiresAt: new Date(expSeconds * 1000) };
}

export type CardLinkVerify =
  | { ok: true; claims: CardLinkClaims }
  | { ok: false; reason: "invalid" | "expired" };

export function verifyCardLinkToken(token: string, now = Date.now()): CardLinkVerify {
  const secret = getVillageCommsSharedSecret();
  if (!secret) return { ok: false, reason: "invalid" };
  const [payload, signature, extra] = token.trim().split(".");
  if (!payload || !signature || extra !== undefined) return { ok: false, reason: "invalid" };

  const expected = Buffer.from(sign(secret, payload));
  const given = Buffer.from(signature);
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) {
    return { ok: false, reason: "invalid" };
  }
  const bytes = Buffer.from(payload, "base64url");
  const version = bytes.length > 0 ? bytes.readUInt8(0) : 0;
  let channel: CardLinkChannel | undefined;
  if (version === VERSION_1 && bytes.length === V1_PAYLOAD_BYTES) {
    channel = "card_page";
  } else if (version === VERSION && bytes.length === PAYLOAD_BYTES) {
    channel = CHANNEL_BY_CODE.get(bytes.readUInt8(37));
  }
  if (!channel) return { ok: false, reason: "invalid" };
  const expiresAt = new Date(bytes.readUInt32BE(33) * 1000);
  if (now > expiresAt.getTime()) return { ok: false, reason: "expired" };
  return {
    ok: true,
    claims: {
      customerId: bytesToUuid(bytes.subarray(1, 17)),
      serviceAgreementId: bytesToUuid(bytes.subarray(17, 33)),
      channel,
      expiresAt,
    },
  };
}
