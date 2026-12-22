import "server-only";

/**
 * Intuit's OAuth 2.0 and Accounting API settings (verified Nov 29, 2026; the
 * PR lists the sources). The OAuth endpoints are the same for sandbox and
 * production; only the API host changes. Every value the founder sets is an env var:
 *
 * - QBO_CLIENT_ID, QBO_CLIENT_SECRET: the app's keys (Development keys for
 *   sandbox, Production keys after Intuit's review).
 * - QBO_ENVIRONMENT: `sandbox` (default) or `production`.
 * - QBO_REDIRECT_URI: pinned, never derived from the request host, so a
 *   forged Host can't send Intuit's code elsewhere. Must match a Redirect URI
 *   in the Intuit app exactly.
 * - QBO_TOKEN_KEY: 32 bytes, base64, for tokens at rest (token-crypto.ts).
 */

export const QBO_SCOPE = "com.intuit.quickbooks.accounting";

export const INTUIT_AUTHORIZE_URL = "https://appcenter.intuit.com/connect/oauth2";
export const INTUIT_TOKEN_URL = "https://oauth.platform.intuit.com/oauth2/v1/tokens/bearer";
export const INTUIT_REVOKE_URL = "https://developer.api.intuit.com/v2/oauth2/tokens/revoke";

/** Intuit's discovery documents (the review questionnaire asks apps to use them). */
export const INTUIT_DISCOVERY_URLS = {
  sandbox: "https://developer.api.intuit.com/.well-known/openid_sandbox_configuration",
  production: "https://developer.api.intuit.com/.well-known/openid_configuration",
} as const;

export const QBO_API_BASE_URLS = {
  sandbox: "https://sandbox-quickbooks.api.intuit.com",
  production: "https://quickbooks.api.intuit.com",
} as const;

/** Intuit answers anything below 75 (or no version) as 75 since Aug 2025; pin it. */
export const QBO_MINOR_VERSION = 75;

export const DEFAULT_QBO_REDIRECT_URI = "https://village.example.com/api/quickbooks/callback";

export type QboEnvironment = keyof typeof QBO_API_BASE_URLS;

export type QboAppConfig = {
  clientId: string;
  clientSecret: string;
  environment: QboEnvironment;
  redirectUri: string;
};

/** The environment tokens are issued for. Anything but `production` is sandbox. */
export function qboEnvironment(): QboEnvironment {
  return process.env.QBO_ENVIRONMENT?.trim().toLowerCase() === "production"
    ? "production"
    : "sandbox";
}

export function qboRedirectUri(): string {
  return process.env.QBO_REDIRECT_URI?.trim() || DEFAULT_QBO_REDIRECT_URI;
}

/** Null when the keys aren't set. Read per call so tests can stub env. */
export function readQboAppConfig(): QboAppConfig | null {
  const clientId = process.env.QBO_CLIENT_ID?.trim();
  const clientSecret = process.env.QBO_CLIENT_SECRET?.trim();
  if (!clientId || !clientSecret) return null;
  return {
    clientId,
    clientSecret,
    environment: qboEnvironment(),
    redirectUri: qboRedirectUri(),
  };
}
