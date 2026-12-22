import "server-only";

import { randomBytes, timingSafeEqual } from "node:crypto";

import { decryptMetaToken, encryptMetaToken } from "@/records/lib/meta/token-crypto";

/**
 * The connect flow's short-lived state between Meta's sign-in and picking the
 * Page, kept in one httpOnly cookie encrypted with META_TOKEN_KEY (the same
 * AES-256-GCM as stored Page tokens). It carries the long-lived user token, so
 * nothing about it is readable in the browser, and nothing goes in the
 * database until a Page is connected.
 *
 * `nonce` is the OAuth `state`: the callback refuses a state that doesn't
 * match the cookie (CSRF). The raw connect link token rides here, not in
 * `state`, so it never reaches Meta's logs.
 */

export const META_CONNECT_COOKIE = "village_meta_connect";
/** Long enough for an agency to sort out a missing permission and come back. */
export const META_CONNECT_SESSION_SECONDS = 60 * 60;

export type MetaConnectSession = {
  v: 1;
  nonce: string;
  mode: "owner" | "link";
  providerProfileId: string;
  /** meta_connect_links.id and the raw token (for the redirect back to /c/[token]); link mode only. */
  linkId: string | null;
  linkToken: string | null;
  /** Set by the callback. */
  userToken: string | null;
  /** ISO time the long-lived user token runs out (expires_in at the exchange); kept with the ads token. */
  userTokenExpiresAt?: string | null;
  metaUserId: string | null;
  metaName: string | null;
  /** Set once a Page is connected, so the test lead step can find it. */
  connectionId: string | null;
  /** Unix seconds. */
  exp: number;
};

export function newConnectNonce(): string {
  return randomBytes(24).toString("base64url");
}

export function sealConnectSession(session: MetaConnectSession): string {
  return encryptMetaToken(JSON.stringify(session));
}

/** Null on a missing, tampered, expired or unreadable cookie. Never throws. */
export function openConnectSession(
  sealed: string | undefined | null,
  nowSeconds: number = Math.floor(Date.now() / 1000),
): MetaConnectSession | null {
  if (!sealed) return null;
  try {
    const parsed = JSON.parse(decryptMetaToken(sealed)) as Partial<MetaConnectSession>;
    if (parsed.v !== 1 || typeof parsed.nonce !== "string") return null;
    if (parsed.mode !== "owner" && parsed.mode !== "link") return null;
    if (typeof parsed.providerProfileId !== "string") return null;
    if (typeof parsed.exp !== "number" || parsed.exp < nowSeconds) return null;
    return {
      v: 1,
      nonce: parsed.nonce,
      mode: parsed.mode,
      providerProfileId: parsed.providerProfileId,
      linkId: parsed.linkId ?? null,
      linkToken: parsed.linkToken ?? null,
      userToken: parsed.userToken ?? null,
      userTokenExpiresAt:
        typeof parsed.userTokenExpiresAt === "string" ? parsed.userTokenExpiresAt : null,
      metaUserId: parsed.metaUserId ?? null,
      metaName: parsed.metaName ?? null,
      connectionId: parsed.connectionId ?? null,
      exp: parsed.exp,
    };
  } catch {
    return null;
  }
}

/** Constant-time compare of the OAuth state with the cookie's nonce. */
export function stateMatches(session: MetaConnectSession, state: string | null): boolean {
  if (!state) return false;
  const a = Buffer.from(session.nonce);
  const b = Buffer.from(state);
  return a.length === b.length && timingSafeEqual(a, b);
}

export function connectCookieOptions(maxAgeSeconds: number = META_CONNECT_SESSION_SECONDS) {
  return {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    // Lax so the cookie comes back on Meta's top-level redirect to the callback.
    sameSite: "lax" as const,
    path: "/",
    maxAge: maxAgeSeconds,
  };
}
