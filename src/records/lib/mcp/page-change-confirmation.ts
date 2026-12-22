import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { isBookingPageChangeKind, type BookingPageChangeKind } from "@/records/lib/booking-page/changes";
import { previewDigest } from "@/records/lib/mcp/send-confirmation";

/**
 * Signed, short-lived tokens for booking page edits from Claude.
 *
 * update_* tools return one with the preview; confirm_page_update only saves
 * when the token is valid, unexpired, for the same business, and the change
 * rebuilt from current data still reads exactly like the preview. The token
 * carries the requested change itself, so confirm saves what was shown.
 * Single use comes from the MCP idempotency table keyed by the nonce.
 */

export const PAGE_CHANGE_TTL_MS = 10 * 60 * 1000;

export type PageChangeClaims = {
  v: 1;
  /** Provider profile the preview was built for. */
  p: string;
  k: BookingPageChangeKind;
  /** The change input, exactly as previewed. */
  c: unknown;
  /** Hash of the preview lines. */
  h: string;
  exp: number;
  /** Nonce; the idempotency key for this save. */
  n: string;
};

// Domain-separated from send confirmations so one kind of token can never
// be replayed as the other, even though both share the connector secret.
function sign(payload: string): string {
  const secret = process.env.MCP_CONFIRM_SECRET?.trim() || process.env.STYTCH_SECRET?.trim();
  if (!secret) throw new Error("Missing MCP_CONFIRM_SECRET (or STYTCH_SECRET) for page changes");
  return createHmac("sha256", secret).update(`page-change.${payload}`).digest("base64url");
}

export function pageChangeDigest(lines: string[]): string {
  return previewDigest({ lines: lines.join("\n") });
}

export function issuePageChangeToken(
  input: {
    providerProfileId: string;
    kind: BookingPageChangeKind;
    change: unknown;
    lines: string[];
  },
  now = Date.now(),
): { token: string; expiresAt: string } {
  const claims: PageChangeClaims = {
    v: 1,
    p: input.providerProfileId,
    k: input.kind,
    c: input.change,
    h: pageChangeDigest(input.lines),
    exp: now + PAGE_CHANGE_TTL_MS,
    n: randomUUID(),
  };
  const payload = Buffer.from(JSON.stringify(claims)).toString("base64url");
  return { token: `${payload}.${sign(payload)}`, expiresAt: new Date(claims.exp).toISOString() };
}

export type PageChangeVerify =
  | { ok: true; claims: PageChangeClaims }
  | { ok: false; reason: "invalid" | "expired" | "wrong_account" };

export function verifyPageChangeToken(
  token: string,
  providerProfileId: string,
  now = Date.now(),
): PageChangeVerify {
  const [payload, signature, extra] = token.trim().split(".");
  if (!payload || !signature || extra !== undefined) return { ok: false, reason: "invalid" };

  const expected = Buffer.from(sign(payload));
  const given = Buffer.from(signature);
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) {
    return { ok: false, reason: "invalid" };
  }

  let claims: PageChangeClaims;
  try {
    claims = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
  } catch {
    return { ok: false, reason: "invalid" };
  }
  if (claims.v !== 1 || typeof claims.exp !== "number" || !isBookingPageChangeKind(claims.k)) {
    return { ok: false, reason: "invalid" };
  }
  if (claims.p !== providerProfileId) return { ok: false, reason: "wrong_account" };
  if (now > claims.exp) return { ok: false, reason: "expired" };
  return { ok: true, claims };
}
