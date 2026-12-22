import { createHash, createHmac, randomUUID, timingSafeEqual } from "node:crypto";

/**
 * Short-lived, signed confirmation tokens for MCP sends.
 *
 * prepare_send returns one alongside the exact message; confirm_send only
 * delivers when the token is valid, unexpired, belongs to the same business,
 * and the message rebuilt from current data still hashes to the previewed one.
 * Stateless (no table); single use comes from the MCP idempotency table keyed
 * by the token's nonce.
 */

export const SEND_CONFIRMATION_TTL_MS = 10 * 60 * 1000;

export type SendKind = "quote" | "invoice" | "payment_reminder";

export type SendConfirmationClaims = {
  v: 1;
  /** Provider profile the preview was built for. */
  p: string;
  k: SendKind;
  /** Quote or invoice id. */
  id: string;
  /** Hash of the previewed message, recipients and amount. */
  h: string;
  /** Expiry, epoch ms. */
  exp: number;
  /** Nonce; the idempotency key for this send. */
  n: string;
  /** Custom text-message wording the provider approved, if any. */
  m?: string;
};

function secret(): string {
  const value = process.env.MCP_CONFIRM_SECRET?.trim() || process.env.STYTCH_SECRET?.trim();
  if (!value)
    throw new Error("Missing MCP_CONFIRM_SECRET (or STYTCH_SECRET) for send confirmation");
  return value;
}

function sign(payload: string): string {
  return createHmac("sha256", secret()).update(payload).digest("base64url");
}

/** Stable hash of everything the provider approves in the preview. */
export function previewDigest(parts: Record<string, unknown>): string {
  const keys = Object.keys(parts).sort();
  const canonical = JSON.stringify(keys.map((key) => [key, parts[key] ?? null]));
  return createHash("sha256").update(canonical).digest("base64url");
}

export function issueSendConfirmation(
  input: {
    providerProfileId: string;
    kind: SendKind;
    id: string;
    digest: string;
    message?: string;
  },
  now = Date.now(),
): { token: string; expiresAt: string; claims: SendConfirmationClaims } {
  const claims: SendConfirmationClaims = {
    v: 1,
    p: input.providerProfileId,
    k: input.kind,
    id: input.id,
    h: input.digest,
    exp: now + SEND_CONFIRMATION_TTL_MS,
    n: randomUUID(),
    ...(input.message ? { m: input.message } : {}),
  };
  const payload = Buffer.from(JSON.stringify(claims)).toString("base64url");
  return {
    token: `${payload}.${sign(payload)}`,
    expiresAt: new Date(claims.exp).toISOString(),
    claims,
  };
}

export type VerifyResult =
  | { ok: true; claims: SendConfirmationClaims }
  | { ok: false; reason: "invalid" | "expired" | "wrong_account" };

export function verifySendConfirmation(
  token: string,
  providerProfileId: string,
  now = Date.now(),
): VerifyResult {
  const [payload, signature, extra] = token.trim().split(".");
  if (!payload || !signature || extra !== undefined) return { ok: false, reason: "invalid" };

  const expected = Buffer.from(sign(payload));
  const given = Buffer.from(signature);
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) {
    return { ok: false, reason: "invalid" };
  }

  let claims: SendConfirmationClaims;
  try {
    claims = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
  } catch {
    return { ok: false, reason: "invalid" };
  }
  if (claims.v !== 1 || typeof claims.exp !== "number") return { ok: false, reason: "invalid" };
  if (claims.p !== providerProfileId) return { ok: false, reason: "wrong_account" };
  if (now > claims.exp) return { ok: false, reason: "expired" };
  return { ok: true, claims };
}

/**
 * Directory reviewers test against a demo business. Sends from these provider
 * profiles run every check and return the normal result, but deliver nothing.
 */
export function isDryRunProfile(providerProfileId: string): boolean {
  const ids = (process.env.MCP_DRY_RUN_PROFILE_IDS ?? "")
    .split(",")
    .map((id) => id.trim())
    .filter(Boolean);
  return ids.includes(providerProfileId);
}

/* ------------------------------------------------------------- crew changes */

/**
 * Crew change tokens (prepare_crew_change / confirm_crew_change). Same TTL and
 * secret as sends, but signed under a separate prefix so a crew token can never
 * be replayed into confirm_send, or a send token into confirm_crew_change.
 */
export type CrewChangeConfirmationClaims = {
  v: 1;
  t: "crew";
  /** Provider profile the preview was built for. */
  p: string;
  /** The exact request the owner approved, replayed on confirm. */
  r: Record<string, unknown>;
  /** previewCrewChange digest. */
  h: string;
  exp: number;
  /** Nonce; the idempotency key for this change (36 chars). */
  n: string;
};

const CREW_TOKEN_PREFIX = "crew.";

export function issueCrewChangeConfirmation(
  input: { providerProfileId: string; request: Record<string, unknown>; digest: string },
  now = Date.now(),
): { token: string; expiresAt: string; claims: CrewChangeConfirmationClaims } {
  const claims: CrewChangeConfirmationClaims = {
    v: 1,
    t: "crew",
    p: input.providerProfileId,
    r: input.request,
    h: input.digest,
    exp: now + SEND_CONFIRMATION_TTL_MS,
    n: randomUUID(),
  };
  const payload = Buffer.from(JSON.stringify(claims)).toString("base64url");
  return {
    token: `${payload}.${sign(CREW_TOKEN_PREFIX + payload)}`,
    expiresAt: new Date(claims.exp).toISOString(),
    claims,
  };
}

export function verifyCrewChangeConfirmation(
  token: string,
  providerProfileId: string,
  now = Date.now(),
):
  | { ok: true; claims: CrewChangeConfirmationClaims }
  | { ok: false; reason: "invalid" | "expired" | "wrong_account" } {
  const [payload, signature, extra] = token.trim().split(".");
  if (!payload || !signature || extra !== undefined) return { ok: false, reason: "invalid" };

  const expected = Buffer.from(sign(CREW_TOKEN_PREFIX + payload));
  const given = Buffer.from(signature);
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) {
    return { ok: false, reason: "invalid" };
  }

  let claims: CrewChangeConfirmationClaims;
  try {
    claims = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
  } catch {
    return { ok: false, reason: "invalid" };
  }
  if (claims.v !== 1 || claims.t !== "crew" || typeof claims.exp !== "number") {
    return { ok: false, reason: "invalid" };
  }
  if (claims.p !== providerProfileId) return { ok: false, reason: "wrong_account" };
  if (now > claims.exp) return { ok: false, reason: "expired" };
  return { ok: true, claims };
}
