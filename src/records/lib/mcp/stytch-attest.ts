import { getStytchClient } from "@/records/lib/mcp/stytch-client";
import { getStytchTrustedAuthProfileId } from "@/records/lib/mcp/env";

export type AttestResult = {
  sessionToken: string;
  sessionJwt: string;
  stytchUserId: string;
};

/**
 * Exchange a Supabase access_token JWT for a Stytch session (Trusted Auth Tokens),
 * then pin the Stytch user's external_id to the Supabase user id. MCP auth
 * resolves accounts by external_id only, so this is what links a connector to
 * exactly one Village account.
 */
export async function attestSupabaseAccessToken(
  accessToken: string,
  supabaseUserId: string,
): Promise<AttestResult> {
  const client = getStytchClient();
  const resp = await client.sessions.attest({
    profile_id: getStytchTrustedAuthProfileId(),
    token: accessToken,
    session_duration_minutes: 60,
  });

  const stytchUserId =
    resp.user_id ||
    ("user" in resp && resp.user && "user_id" in resp.user
      ? String((resp.user as { user_id?: string }).user_id)
      : undefined);
  if (!resp.session_token || !resp.session_jwt || !stytchUserId) {
    throw new Error("Stytch attest did not return a complete session");
  }

  const currentExternalId =
    "user" in resp && resp.user
      ? (resp.user as { external_id?: string | null }).external_id
      : undefined;
  if (currentExternalId !== supabaseUserId) {
    await client.users.update({ user_id: stytchUserId, external_id: supabaseUserId });
  }

  return {
    sessionToken: resp.session_token,
    sessionJwt: resp.session_jwt,
    stytchUserId,
  };
}
