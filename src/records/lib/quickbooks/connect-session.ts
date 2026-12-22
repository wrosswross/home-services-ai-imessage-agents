import "server-only";

import { randomBytes, timingSafeEqual } from "node:crypto";

import { decryptQboToken, encryptQboToken } from "@/records/lib/quickbooks/token-crypto";

/**
 * The connect flow's state between "Connect QuickBooks" and Intuit's
 * callback: one httpOnly cookie sealed with QBO_TOKEN_KEY. `nonce` is the
 * OAuth `state`; the callback refuses a state that doesn't match it (CSRF),
 * and the cookie names the business, so the callback never trusts a
 * business id from the URL.
 */

export const QBO_CONNECT_COOKIE = "village_qbo_connect";
/** Long enough to sign in to Intuit and pick a company. */
export const QBO_CONNECT_SESSION_SECONDS = 30 * 60;

export type QboConnectSession = {
  v: 1;
  nonce: string;
  providerProfileId: string;
  userId: string;
  /** Unix seconds. */
  exp: number;
};

export function newConnectNonce(): string {
  return randomBytes(24).toString("base64url");
}

export function sealQboConnectSession(session: QboConnectSession): string {
  return encryptQboToken(JSON.stringify(session));
}

/** Null on a missing, tampered, expired or unreadable cookie. Never throws. */
export function openQboConnectSession(
  sealed: string | undefined | null,
  nowSeconds: number = Math.floor(Date.now() / 1000),
): QboConnectSession | null {
  if (!sealed) return null;
  try {
    const parsed = JSON.parse(decryptQboToken(sealed)) as Partial<QboConnectSession>;
    if (parsed.v !== 1 || typeof parsed.nonce !== "string") return null;
    if (typeof parsed.providerProfileId !== "string" || typeof parsed.userId !== "string") {
      return null;
    }
    if (typeof parsed.exp !== "number" || parsed.exp < nowSeconds) return null;
    return {
      v: 1,
      nonce: parsed.nonce,
      providerProfileId: parsed.providerProfileId,
      userId: parsed.userId,
      exp: parsed.exp,
    };
  } catch {
    return null;
  }
}

/** Constant-time compare of the OAuth state with the cookie's nonce. */
export function qboStateMatches(session: QboConnectSession, state: string | null): boolean {
  if (!state) return false;
  const a = Buffer.from(session.nonce);
  const b = Buffer.from(state);
  return a.length === b.length && timingSafeEqual(a, b);
}

export function qboConnectCookieOptions(maxAgeSeconds: number = QBO_CONNECT_SESSION_SECONDS) {
  return {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    // Lax so the cookie comes back on Intuit's top-level redirect to the callback.
    sameSite: "lax" as const,
    path: "/",
    maxAge: maxAgeSeconds,
  };
}
