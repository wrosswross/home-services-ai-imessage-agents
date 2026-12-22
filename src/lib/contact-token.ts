import crypto from "node:crypto";

import { env } from "@/lib/env";

function requireSecret(): string {
  if (!env.CONTACT_TOKEN_SECRET) {
    throw new Error("CONTACT_TOKEN_SECRET is required for contact token operations.");
  }
  return env.CONTACT_TOKEN_SECRET;
}

/**
 * Generate a contact token encoding a provider profile ID.
 * Token is URL-safe and expires after 48 hours.
 */
export function generateContactToken(providerProfileId: string): string {
  const secret = requireSecret();
  const expiresAt = Math.floor(Date.now() / 1000) + 48 * 60 * 60;
  const payload = `${providerProfileId}.${expiresAt}`;
  const signature = crypto
    .createHmac("sha256", secret)
    .update(payload)
    .digest("base64url")
    .slice(0, 12);
  return `${payload}.${signature}`;
}

/**
 * Verify a contact token and extract the provider profile ID.
 * Returns null if the token is invalid, tampered, or expired.
 */
export function verifyContactToken(token: string): string | null {
  try {
    const lastDotIndex = token.lastIndexOf(".");
    if (lastDotIndex === -1) return null;

    const payload = token.slice(0, lastDotIndex);
    const signature = token.slice(lastDotIndex + 1);
    if (!payload || !signature) return null;

    const tsDotIndex = payload.lastIndexOf(".");
    if (tsDotIndex === -1) return null;

    const providerProfileId = payload.slice(0, tsDotIndex);
    const expiresAtStr = payload.slice(tsDotIndex + 1);
    if (!providerProfileId || !expiresAtStr) return null;

    const secret = requireSecret();
    const expectedSig = crypto
      .createHmac("sha256", secret)
      .update(payload)
      .digest("base64url")
      .slice(0, 12);

    // Timing-safe comparison to prevent side-channel attacks
    if (signature.length !== expectedSig.length) return null;
    const sigBuffer = Buffer.from(signature);
    const expectedBuffer = Buffer.from(expectedSig);
    if (!crypto.timingSafeEqual(sigBuffer, expectedBuffer)) return null;

    const expiresAt = parseInt(expiresAtStr, 10);
    if (isNaN(expiresAt) || Math.floor(Date.now() / 1000) > expiresAt) return null;

    return providerProfileId;
  } catch {
    return null;
  }
}
