import { createHash, randomBytes } from "node:crypto";

// Claim links carry a random token. Only its SHA-256 is stored, so a leaked
// table row can never be turned back into a working link.

/** How long a claim link works. Long enough for an owner who reads texts late. */
export const CLAIM_LINK_TTL_DAYS = 14;

export function hashClaimToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export function newClaimToken(): { token: string; tokenHash: string } {
  const token = randomBytes(24).toString("base64url");
  return { token, tokenHash: hashClaimToken(token) };
}

export function claimLinkExpiry(now: Date = new Date()): Date {
  return new Date(now.getTime() + CLAIM_LINK_TTL_DAYS * 24 * 60 * 60 * 1000);
}

/** Tokens are 32 URL-safe characters. Anything else is not worth a lookup. */
export function isWellFormedClaimToken(token: string): boolean {
  return /^[A-Za-z0-9_-]{32}$/.test(token);
}

export function claimPath(token: string): string {
  return `/claim/${token}`;
}
