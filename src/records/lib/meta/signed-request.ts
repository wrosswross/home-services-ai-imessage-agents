import { createHmac, timingSafeEqual } from "node:crypto";

/**
 * Meta's `signed_request` (deauthorize and data deletion callbacks): two
 * base64url parts joined by ".", a signature and a JSON payload. The
 * signature is HMAC-SHA256 of the encoded payload string with the app
 * secret. Docs read Nov 29, 2026:
 * https://developers.facebook.com/docs/development/create-an-app/app-dashboard/data-deletion-callback
 * Payload fields Village reads: algorithm ("HMAC-SHA256"), issued_at,
 * user_id (app-scoped), and profile_id (a Page, on some deauthorize calls).
 */
export type SignedRequestPayload = {
  algorithm: string;
  userId: string | null;
  profileId: string | null;
  issuedAt: number | null;
};

const b64url = (value: string): Buffer =>
  Buffer.from(value.replace(/-/g, "+").replace(/_/g, "/"), "base64");

const str = (value: unknown): string | null => {
  if (typeof value === "string" && value.trim() && value.trim() !== "0") return value.trim();
  if (typeof value === "number" && Number.isFinite(value) && value !== 0) return String(value);
  return null;
};

/** The verified payload, or null when the signature, algorithm or JSON is wrong. */
export function parseSignedRequest(
  signedRequest: string | null | undefined,
  appSecret: string,
): SignedRequestPayload | null {
  if (!signedRequest || !appSecret || signedRequest.length > 8192) return null;
  const dot = signedRequest.indexOf(".");
  if (dot <= 0 || dot === signedRequest.length - 1) return null;
  const encodedSig = signedRequest.slice(0, dot);
  const encodedPayload = signedRequest.slice(dot + 1);

  const expected = createHmac("sha256", appSecret).update(encodedPayload, "utf8").digest();
  const given = b64url(encodedSig);
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;

  let data: Record<string, unknown>;
  try {
    data = JSON.parse(b64url(encodedPayload).toString("utf8")) as Record<string, unknown>;
  } catch {
    return null;
  }
  if (!data || typeof data !== "object") return null;
  const algorithm = typeof data.algorithm === "string" ? data.algorithm : "";
  if (algorithm.toUpperCase() !== "HMAC-SHA256") return null;
  return {
    algorithm,
    userId: str(data.user_id),
    profileId: str(data.profile_id),
    issuedAt: typeof data.issued_at === "number" ? data.issued_at : null,
  };
}

/** Reads `signed_request` from Meta's form-encoded POST body. */
export async function readSignedRequestParam(request: Request): Promise<string | null> {
  const raw = await request.text().catch(() => "");
  if (!raw) return null;
  return new URLSearchParams(raw).get("signed_request");
}
