import "server-only";

import {
  INTUIT_AUTHORIZE_URL,
  INTUIT_DISCOVERY_URLS,
  INTUIT_REVOKE_URL,
  INTUIT_TOKEN_URL,
  QBO_SCOPE,
  type QboAppConfig,
  type QboEnvironment,
} from "@/records/lib/quickbooks/config";

/**
 * Intuit's OAuth 2.0 authorization code flow: the authorize redirect, the
 * code exchange, refresh and revoke. Token calls use HTTP Basic with the
 * client id and secret, a form body and Accept: application/json.
 *
 * Access tokens last an hour (`expires_in`, 3600). The refresh token rotates:
 * every refresh answers with the refresh token to keep, which may be a new
 * value, so callers must store `refreshToken` from every response (see
 * tokens.ts). `x_refresh_token_expires_in` is the refresh token's remaining
 * life under Intuit's five-year cap.
 */

const TOKEN_TIMEOUT_MS = 10_000;

export type QboTokenSet = {
  accessToken: string;
  refreshToken: string;
  accessTokenExpiresAt: Date;
  refreshTokenExpiresAt: Date | null;
};

/** Intuit refused the grant: the refresh token is spent, revoked or expired. Reconnect needed. */
export class QboInvalidGrantError extends Error {
  readonly intuitTid: string | null;
  constructor(message = "invalid_grant", intuitTid: string | null = null) {
    super(message);
    this.name = "QboInvalidGrantError";
    this.intuitTid = intuitTid;
  }
}

/** Anything else (network, 5xx, a malformed answer). Worth retrying later. */
export class QboTokenRequestError extends Error {
  readonly status: number | null;
  readonly intuitTid: string | null;
  constructor(message: string, status: number | null, intuitTid: string | null = null) {
    super(message);
    this.name = "QboTokenRequestError";
    this.status = status;
    this.intuitTid = intuitTid;
  }
}

type Endpoints = { authorize: string; token: string; revoke: string };

const FALLBACK_ENDPOINTS: Endpoints = {
  authorize: INTUIT_AUTHORIZE_URL,
  token: INTUIT_TOKEN_URL,
  revoke: INTUIT_REVOKE_URL,
};

const discoveryCache = new Map<QboEnvironment, { endpoints: Endpoints; until: number }>();
const DISCOVERY_TTL_MS = 6 * 60 * 60 * 1000;

const isIntuitHttps = (value: unknown): value is string => {
  if (typeof value !== "string") return false;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && url.hostname.endsWith(".intuit.com");
  } catch {
    return false;
  }
};

/**
 * Endpoints from Intuit's discovery document, cached for six hours, falling
 * back to the documented values when it can't be read. Only https URLs on
 * intuit.com are taken from it.
 */
export async function intuitEndpoints(environment: QboEnvironment): Promise<Endpoints> {
  const cached = discoveryCache.get(environment);
  if (cached && cached.until > Date.now()) return cached.endpoints;
  let endpoints = FALLBACK_ENDPOINTS;
  try {
    const res = await fetch(INTUIT_DISCOVERY_URLS[environment], {
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(3_000),
    });
    if (res.ok) {
      const doc = (await res.json()) as Record<string, unknown>;
      endpoints = {
        authorize: isIntuitHttps(doc.authorization_endpoint)
          ? doc.authorization_endpoint
          : FALLBACK_ENDPOINTS.authorize,
        token: isIntuitHttps(doc.token_endpoint) ? doc.token_endpoint : FALLBACK_ENDPOINTS.token,
        revoke: isIntuitHttps(doc.revocation_endpoint)
          ? doc.revocation_endpoint
          : FALLBACK_ENDPOINTS.revoke,
      };
    }
  } catch {
    // Fall back to the documented endpoints; connect must not hang on this.
  }
  discoveryCache.set(environment, { endpoints, until: Date.now() + DISCOVERY_TTL_MS });
  return endpoints;
}

/** Test hook: forget cached discovery answers. */
export function resetIntuitDiscoveryCache(): void {
  discoveryCache.clear();
}

/** Intuit's consent page: accounting scope only (Village takes cards through Stripe). */
export async function buildAuthorizeUrl(app: QboAppConfig, state: string): Promise<string> {
  const { authorize } = await intuitEndpoints(app.environment);
  const url = new URL(authorize);
  url.searchParams.set("client_id", app.clientId);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("scope", QBO_SCOPE);
  url.searchParams.set("redirect_uri", app.redirectUri);
  url.searchParams.set("state", state);
  return url.toString();
}

const basicAuth = (app: QboAppConfig): string =>
  `Basic ${Buffer.from(`${app.clientId}:${app.clientSecret}`).toString("base64")}`;

/** Parses a token response; exported for tests. */
export function parseTokenResponse(body: unknown, now: Date = new Date()): QboTokenSet {
  const data = (body ?? {}) as Record<string, unknown>;
  const accessToken = typeof data.access_token === "string" ? data.access_token : "";
  const refreshToken = typeof data.refresh_token === "string" ? data.refresh_token : "";
  if (!accessToken || !refreshToken) {
    throw new QboTokenRequestError("Token response is missing a token", null);
  }
  const expiresIn = Number(data.expires_in);
  const refreshExpiresIn = Number(data.x_refresh_token_expires_in);
  return {
    accessToken,
    refreshToken,
    // Missing or odd expires_in: assume the documented hour.
    accessTokenExpiresAt: new Date(
      now.getTime() + (Number.isFinite(expiresIn) && expiresIn > 0 ? expiresIn : 3600) * 1000,
    ),
    refreshTokenExpiresAt:
      Number.isFinite(refreshExpiresIn) && refreshExpiresIn > 0
        ? new Date(now.getTime() + refreshExpiresIn * 1000)
        : null,
  };
}

async function tokenRequest(app: QboAppConfig, form: Record<string, string>): Promise<QboTokenSet> {
  const { token } = await intuitEndpoints(app.environment);
  let res: Response;
  try {
    res = await fetch(token, {
      method: "POST",
      headers: {
        Authorization: basicAuth(app),
        Accept: "application/json",
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams(form).toString(),
      signal: AbortSignal.timeout(TOKEN_TIMEOUT_MS),
    });
  } catch (err) {
    throw new QboTokenRequestError(
      err instanceof Error ? err.message : "Token request failed",
      null,
    );
  }
  const intuitTid = res.headers.get("intuit_tid");
  const body: unknown = await res.json().catch(() => null);
  if (!res.ok) {
    const error =
      body && typeof body === "object" && "error" in body
        ? String((body as { error: unknown }).error)
        : "";
    // 400 invalid_grant: the code or refresh token is no good any more.
    if (error === "invalid_grant") throw new QboInvalidGrantError("invalid_grant", intuitTid);
    throw new QboTokenRequestError(
      `Token request failed (${res.status}${error ? `, ${error}` : ""})`,
      res.status,
      intuitTid,
    );
  }
  return parseTokenResponse(body);
}

/** Trades the callback's code for tokens. The redirect URI must equal the authorize one. */
export async function exchangeAuthorizationCode(
  app: QboAppConfig,
  code: string,
): Promise<QboTokenSet> {
  return tokenRequest(app, {
    grant_type: "authorization_code",
    code,
    redirect_uri: app.redirectUri,
  });
}

/** One refresh. The answer's refresh token is the one to store from now on. */
export async function refreshAccessToken(
  app: QboAppConfig,
  refreshToken: string,
): Promise<QboTokenSet> {
  return tokenRequest(app, { grant_type: "refresh_token", refresh_token: refreshToken });
}

export type QboRevokeOutcome = { ok: boolean; status: number | null; intuitTid: string | null };

/**
 * Revokes the grant at Intuit (revoking the refresh token ends the whole
 * connection). `ok` when Intuit confirmed, or the token was already dead.
 * The status and `intuit_tid` are kept so a failure can be traced.
 */
export async function revokeTokenWithOutcome(
  app: QboAppConfig,
  tokenValue: string,
): Promise<QboRevokeOutcome> {
  const { revoke } = await intuitEndpoints(app.environment);
  try {
    const res = await fetch(revoke, {
      method: "POST",
      headers: {
        Authorization: basicAuth(app),
        Accept: "application/json",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ token: tokenValue }),
      signal: AbortSignal.timeout(TOKEN_TIMEOUT_MS),
    });
    // 200 revoked; 400 means the token was already invalid, which is the same outcome.
    return {
      ok: res.ok || res.status === 400,
      status: res.status,
      intuitTid: res.headers.get("intuit_tid"),
    };
  } catch {
    return { ok: false, status: null, intuitTid: null };
  }
}

/** revokeTokenWithOutcome for callers that only need yes or no. */
export async function revokeToken(app: QboAppConfig, tokenValue: string): Promise<boolean> {
  return (await revokeTokenWithOutcome(app, tokenValue)).ok;
}
