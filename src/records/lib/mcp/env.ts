/** Normalize and read Stytch Connected Apps env for MCP. */
import { getSiteUrl } from "@/records/lib/site-url";

function requireStytchEnv(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) {
    throw new Error(`Missing required env var ${name}`);
  }
  return value;
}

/** Fix common `https:https://` paste typos and strip trailing slash. */
export function normalizeStytchDomain(raw: string): string {
  let domain = raw.trim();
  domain = domain.replace(/^https:https:\/\//i, "https://");
  domain = domain.replace(/^http:https:\/\//i, "https://");
  if (!/^https?:\/\//i.test(domain)) {
    domain = `https://${domain}`;
  }
  return domain.replace(/\/+$/, "");
}

export function getStytchDomain(): string {
  return normalizeStytchDomain(requireStytchEnv("STYTCH_DOMAIN"));
}

export function getStytchProjectId(): string {
  return requireStytchEnv("STYTCH_PROJECT_ID");
}

export function getStytchSecret(): string {
  return requireStytchEnv("STYTCH_SECRET");
}

export function getStytchPublicToken(): string {
  return (
    process.env.NEXT_PUBLIC_STYTCH_PUBLIC_TOKEN?.trim() || requireStytchEnv("STYTCH_PUBLIC_TOKEN")
  );
}

export function getStytchTrustedAuthProfileId(): string {
  return requireStytchEnv("STYTCH_TRUSTED_AUTH_PROFILE_ID");
}

/**
 * Public MCP resource URL (RFC 9728 `resource`). Local requests use their own
 * origin so connectors match the host they hit.
 */
export function getMcpResourceUrl(requestUrl?: string): string {
  if (requestUrl) {
    try {
      const origin = new URL(requestUrl).origin;
      if (origin.includes("localhost") || origin.includes("127.0.0.1")) {
        return `${origin}/api/mcp`;
      }
    } catch {
      // fall through to the configured URL
    }
  }
  const configured = process.env.MCP_RESOURCE_URL?.trim();
  if (configured) return configured.replace(/\/+$/, "");
  return `${getSiteUrl().replace(/\/+$/, "")}/api/mcp`;
}

/**
 * Resource URL for the intake connector (`/api/mcp-intake`): starts without
 * sign-in and asks for it only when an account tool is called.
 */
export function getMcpIntakeResourceUrl(requestUrl?: string): string {
  return getMcpResourceUrl(requestUrl).replace(/\/api\/mcp$/, "/api/mcp-intake");
}

export const MCP_SCOPES = {
  read: "village:read",
  write: "village:write",
} as const;

/**
 * Scopes advertised on PRM / requested during OAuth.
 * Only list scopes that exist in Stytch RBAC (Management → RBAC Policies →
 * Scopes); requesting an undefined scope fails consent with "An invalid scope
 * has been requested." `village:write` is advertised before write tools ship
 * so connectors get it at first consent and never need to reconnect.
 */
export const MCP_SCOPES_SUPPORTED = [
  "openid",
  "email",
  "profile",
  MCP_SCOPES.read,
  MCP_SCOPES.write,
] as const;
