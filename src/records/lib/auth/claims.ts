import { NextResponse } from "next/server";
import { createClient } from "@/records/lib/supabase/server";
import { getSupabaseAdminClient } from "@/records/lib/supabase/admin";
import { apiError } from "@/records/lib/api/errors";
import { prisma } from "@/records/lib/prisma";

/** JWT claims shape returned by Supabase `auth.getClaims()`. */
export type AuthClaims = {
  sub?: string;
  email?: string;
  phone?: string;
  phone_confirmed_at?: string;
  app_metadata?: Record<string, unknown>;
  user_metadata?: Record<string, unknown>;
  [key: string]: unknown;
};

export type AuthClaimsResult = {
  userId: string;
  claims: AuthClaims;
};

export type AuthUserResult = { userId: string } | NextResponse;
export type AuthClaimsOrError = AuthClaimsResult | NextResponse;

export function isAuthError<T extends object>(result: T | NextResponse): result is NextResponse {
  return result instanceof NextResponse;
}

/** Verifies the session JWT locally via Supabase JWKS (no auth-server hop). */
export async function getAuthClaims(): Promise<AuthClaimsResult | null> {
  const supabase = await createClient();
  const { data, error } = await supabase.auth.getClaims();
  const sub = data?.claims?.sub;
  if (error || !sub) return null;
  return {
    userId: sub,
    claims: data.claims as AuthClaims,
  };
}

/** Returns `{ userId }` or a 401 `apiError` response for API routes. */
export async function requireAuthUser(): Promise<AuthUserResult> {
  const auth = await getAuthClaims();
  if (!auth) {
    return apiError("Not authenticated", "ApiErrors.auth.notAuthenticated", {
      status: 401,
    });
  }
  return { userId: auth.userId };
}

/**
 * Returns `{ userId, claims }` from a single verification, or a 401.
 *
 * Use this instead of `requireAuthUser()` followed by `getAuthClaims()`; that
 * pair verifies the JWT twice per request, which several routes were doing,
 * including `/api/home/bootstrap` (the endpoint that exists to make dashboard
 * loads fast).
 */
export async function requireAuthClaims(): Promise<AuthClaimsOrError> {
  const auth = await getAuthClaims();
  if (!auth) {
    return apiError("Not authenticated", "ApiErrors.auth.notAuthenticated", {
      status: 401,
    });
  }
  return auth;
}

const PROVIDER_PROFILE_ID_KEY = "provider_profile_id";

/** Reads `provider_profile_id` from JWT app_metadata, with a DB fallback. */
export async function requireProviderProfileId(
  userId: string,
  claims: AuthClaims,
): Promise<string> {
  const fromClaim = claims.app_metadata?.[PROVIDER_PROFILE_ID_KEY];
  if (typeof fromClaim === "string" && fromClaim.length > 0) {
    return fromClaim;
  }

  console.warn(
    "[auth/claims] provider_profile_id missing from JWT app_metadata; falling back to DB lookup",
    { userId },
  );

  const profile = await prisma.providerProfile.findUnique({
    where: { userId },
    select: { id: true },
  });
  if (!profile) {
    throw new Error("Provider profile not found");
  }
  return profile.id;
}

/** Stamps `provider_profile_id` into Supabase app_metadata (merged, not replaced). */
export async function stampProviderProfileClaim(
  userId: string,
  profileId: string,
): Promise<{ ok: true } | { ok: false; error: string }> {
  try {
    const admin = getSupabaseAdminClient();
    const { data: existing, error: readError } = await admin.auth.admin.getUserById(userId);
    if (readError) {
      return { ok: false, error: readError.message };
    }

    const appMetadata = {
      ...(existing.user?.app_metadata ?? {}),
      [PROVIDER_PROFILE_ID_KEY]: profileId,
    };

    const { error: updateError } = await admin.auth.admin.updateUserById(userId, {
      app_metadata: appMetadata,
    });
    if (updateError) {
      return { ok: false, error: updateError.message };
    }
    return { ok: true };
  } catch (err) {
    const message = err instanceof Error ? err.message : "Unknown error";
    return { ok: false, error: message };
  }
}

export function readProviderProfileIdFromClaims(claims: AuthClaims): string | null {
  const value = claims.app_metadata?.[PROVIDER_PROFILE_ID_KEY];
  return typeof value === "string" && value.length > 0 ? value : null;
}
