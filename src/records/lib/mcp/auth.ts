import type { AuthInfo } from "@modelcontextprotocol/sdk/server/auth/types.js";
import { prisma } from "@/records/lib/prisma";
import { getMcpIntakeResourceUrl, getMcpResourceUrl, MCP_SCOPES } from "@/records/lib/mcp/env";
import { getStytchClient } from "@/records/lib/mcp/stytch-client";
import { touchGrantLastUsed, upsertGrantFromToken } from "@/records/lib/mcp/grants";

export type McpContext = {
  providerProfileId: string;
  userId: string;
  stytchUserId: string;
  scopes: string[];
  grantId: string | null;
  clientId: string | null;
  /** Provider IANA timezone; job times are stored as wall-clock fields in it. */
  timezone?: string | null;
  /** Connector's registered name (e.g. "Claude"), when Stytch reported one. */
  clientName?: string | null;
  /** Set by write tools so the per-call audit row names what changed. */
  audit?: { entityType: string; entityId: string };
};

type IntrospectShape = {
  subject?: string;
  sub?: string;
  audience?: string | string[];
  client_id?: string;
  scope?: string;
  expires_at?: number;
  [key: string]: unknown;
};

function scopeList(scope: string | undefined): string[] {
  if (!scope?.trim()) return [];
  return scope.split(/\s+/).filter(Boolean);
}

function audienceAsClientId(
  audience: string | string[] | undefined,
  clientId?: string,
): string | null {
  if (clientId) return clientId;
  if (Array.isArray(audience)) return audience[0] ?? null;
  return audience ?? null;
}

/**
 * Resolve the Village business ProviderProfile for an authenticated Supabase user id,
 * including active cofounder access (owner profile).
 */
export async function resolveBusinessProfileForUserId(userId: string) {
  const ownProfile = await prisma.providerProfile.findUnique({
    where: { userId },
  });
  if (!ownProfile) return null;

  // Prefer acting as owner of a business where this user is an active cofounder
  // only when they explicitly target one; for MCP v1, use own profile first,
  // then fall back to first active owner link (same capability as dashboard default).
  return ownProfile;
}

/**
 * Stytch users are linked to Village accounts by external_id, pinned at attest
 * time (src/lib/mcp/stytch-attest.ts). There is deliberately no email fallback:
 * a matching email is not proof the Stytch user is the same person.
 */
async function resolveSupabaseUserIdFromStytchUser(stytchUserId: string): Promise<string | null> {
  const client = getStytchClient();
  try {
    const resp = await client.users.get({ user_id: stytchUserId });
    // SDK response is flat User fields on the response in some versions,
    // or nested under `.user` in others; support both.
    const user = ("user" in resp && resp.user ? resp.user : resp) as {
      external_id?: string | null;
    };
    return user.external_id || null;
  } catch {
    return null;
  }
}

export async function buildMcpContextFromAuthInfo(authInfo: AuthInfo): Promise<McpContext | null> {
  const extra = (authInfo.extra ?? {}) as IntrospectShape;
  const stytchUserId =
    (typeof extra.subject === "string" && extra.subject) ||
    (typeof extra.sub === "string" && extra.sub) ||
    null;
  if (!stytchUserId) return null;

  const scopes = authInfo.scopes?.length
    ? authInfo.scopes
    : scopeList(typeof extra.scope === "string" ? extra.scope : undefined);

  if (!scopes.includes(MCP_SCOPES.read) && !scopes.includes(MCP_SCOPES.write)) {
    // OpenID-only tokens cannot call Village tools
    if (!scopes.some((s) => s.startsWith("village:"))) {
      return null;
    }
  }

  const supabaseUserId = await resolveSupabaseUserIdFromStytchUser(stytchUserId);
  if (!supabaseUserId) return null;

  const profile = await resolveBusinessProfileForUserId(supabaseUserId);
  if (!profile) return null;

  const clientId =
    authInfo.clientId ||
    audienceAsClientId(
      extra.audience as string | string[] | undefined,
      typeof extra.client_id === "string" ? extra.client_id : undefined,
    );

  const grant = await upsertGrantFromToken({
    providerProfileId: profile.id,
    stytchUserId,
    clientId,
    scopes,
  });

  if (grant?.revokedAt) return null;

  if (grant) {
    await touchGrantLastUsed(grant.id);
  }

  return {
    providerProfileId: profile.id,
    userId: supabaseUserId,
    stytchUserId,
    scopes,
    grantId: grant?.id ?? null,
    clientId,
    timezone: profile.timezone,
    clientName: grant?.clientName ?? null,
  };
}

function normalizeResource(value: string): string | null {
  try {
    const url = new URL(value);
    return `${url.origin}${url.pathname.replace(/\/+$/, "")}`;
  } catch {
    return null;
  }
}

/**
 * Resource URLs this server answers to: the account connector (`/api/mcp`),
 * the intake connector (`/api/mcp-intake`), and each one's transport path.
 * Both are Village's own resources behind the same authorization server.
 */
function acceptedResources(requestUrl: string): Set<string> {
  const accepted = new Set<string>();
  for (const url of [getMcpResourceUrl(requestUrl), getMcpIntakeResourceUrl(requestUrl)]) {
    const base = normalizeResource(url);
    if (base) {
      accepted.add(base);
      accepted.add(`${base}/mcp`);
    }
  }
  return accepted;
}

/**
 * RFC 8707 / MCP auth: reject tokens minted for a different resource server.
 * Stytch already pins `aud` to this project ID. URL entries in `aud` must name
 * Village MCP. Set MCP_REQUIRE_RESOURCE_AUDIENCE=true to also reject tokens
 * that carry no resource URL at all.
 */
export function audienceMatchesResource(
  audience: string | string[] | undefined,
  requestUrl: string,
): boolean {
  const entries = Array.isArray(audience) ? audience : audience ? [audience] : [];
  const resourceEntries = entries
    .map((entry) => (/^https?:\/\//i.test(entry) ? normalizeResource(entry) : null))
    .filter((entry): entry is string => entry !== null);

  if (resourceEntries.length === 0) {
    return process.env.MCP_REQUIRE_RESOURCE_AUDIENCE !== "true";
  }

  const accepted = acceptedResources(requestUrl);
  return resourceEntries.some((entry) => accepted.has(entry));
}

export async function verifyMcpAccessToken(
  req: Request,
  bearerToken?: string,
): Promise<AuthInfo | undefined> {
  if (!bearerToken) return undefined;

  const client = getStytchClient();
  try {
    const tokenData = (await client.idp.introspectTokenLocal(
      bearerToken,
    )) as unknown as IntrospectShape;

    if (!audienceMatchesResource(tokenData.audience, req.url)) {
      console.warn("[mcp] token audience does not match this resource");
      return undefined;
    }

    const scopes = scopeList(typeof tokenData.scope === "string" ? tokenData.scope : undefined);
    const clientId = audienceAsClientId(
      tokenData.audience as string | string[] | undefined,
      typeof tokenData.client_id === "string" ? tokenData.client_id : undefined,
    );

    return {
      token: bearerToken,
      clientId: clientId ?? "unknown",
      scopes,
      expiresAt: typeof tokenData.expires_at === "number" ? tokenData.expires_at : undefined,
      extra: tokenData,
    };
  } catch {
    return undefined;
  }
}

export function hasMcpScope(ctx: McpContext, scope: string): boolean {
  return ctx.scopes.includes(scope);
}
