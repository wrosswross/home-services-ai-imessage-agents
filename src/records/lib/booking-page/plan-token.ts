import "server-only";

import { createHash, createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { getVillageCommsSharedSecret } from "@/records/lib/jobs/internal-secret";
import { isBookingPageChangeKind, type BookingPageChangeKind } from "./changes";

/**
 * Ties a text "apply" to the exact preview Vinny showed the owner.
 *
 * `plan` on /api/internal/comms/booking-page returns one of these; `apply`
 * only saves with a valid, unexpired token for the same business, saves the
 * change inside it (not whatever the caller sends), and refuses if the
 * change rebuilt from current data no longer reads like the preview.
 * The messaging side also reads `iat` to refuse a save in the same turn as its
 * preview. Format: base64url(JSON claims) + "." + HMAC, signed with the
 * comms secret under its own prefix so it can't pass as any other token.
 */

export const PLAN_TOKEN_TTL_MS = 10 * 60 * 1000;
const DOMAIN = "comms-booking-page-plan.";

export type PlanTokenClaims = {
  v: 1;
  /** Provider profile the preview was built for. */
  p: string;
  k: BookingPageChangeKind;
  /** The change input, exactly as previewed. */
  c: unknown;
  /** Hash of the preview lines. */
  h: string;
  /** Issued at, epoch ms. */
  iat: number;
  exp: number;
  /** Nonce; makes each token single use. */
  n: string;
};

function sign(secret: string, payload: string): string {
  return createHmac("sha256", secret).update(`${DOMAIN}${payload}`).digest("base64url");
}

export function linesDigest(lines: string[]): string {
  return createHash("sha256").update(lines.join("\n")).digest("base64url");
}

export function issuePlanToken(
  input: {
    providerProfileId: string;
    kind: BookingPageChangeKind;
    change: unknown;
    lines: string[];
  },
  now = Date.now(),
): { token: string; issuedAt: string; expiresAt: string } | null {
  const secret = getVillageCommsSharedSecret();
  if (!secret) return null;
  const claims: PlanTokenClaims = {
    v: 1,
    p: input.providerProfileId,
    k: input.kind,
    c: input.change,
    h: linesDigest(input.lines),
    iat: now,
    exp: now + PLAN_TOKEN_TTL_MS,
    n: randomUUID(),
  };
  const payload = Buffer.from(JSON.stringify(claims)).toString("base64url");
  return {
    token: `${payload}.${sign(secret, payload)}`,
    issuedAt: new Date(claims.iat).toISOString(),
    expiresAt: new Date(claims.exp).toISOString(),
  };
}

export type PlanTokenVerify =
  | { ok: true; claims: PlanTokenClaims }
  | { ok: false; reason: "invalid" | "expired" | "wrong_account" };

export function verifyPlanToken(
  token: string,
  providerProfileId: string,
  now = Date.now(),
): PlanTokenVerify {
  const secret = getVillageCommsSharedSecret();
  if (!secret) return { ok: false, reason: "invalid" };
  const [payload, signature, extra] = token.trim().split(".");
  if (!payload || !signature || extra !== undefined) return { ok: false, reason: "invalid" };

  const expected = Buffer.from(sign(secret, payload));
  const given = Buffer.from(signature);
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) {
    return { ok: false, reason: "invalid" };
  }
  let claims: PlanTokenClaims;
  try {
    claims = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
  } catch {
    return { ok: false, reason: "invalid" };
  }
  if (
    claims.v !== 1 ||
    typeof claims.exp !== "number" ||
    typeof claims.iat !== "number" ||
    typeof claims.n !== "string" ||
    !isBookingPageChangeKind(claims.k)
  ) {
    return { ok: false, reason: "invalid" };
  }
  if (claims.p !== providerProfileId) return { ok: false, reason: "wrong_account" };
  if (now > claims.exp) return { ok: false, reason: "expired" };
  return { ok: true, claims };
}
