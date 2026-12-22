import { cache } from "react";
import { getProviderProfileCore, getProviderUserRow } from "@/records/lib/server/provider-session";
import type { ProviderPlanInput } from "@/records/lib/tier/features";

/**
 * Resolves the provider's plan input for feature gating.
 * Wrapped in React `cache()` so layout + page (or multiple API helpers in one
 * request) share a single profile/user fetch.
 */
const getProviderPlanAccess = cache(async (userId: string): Promise<ProviderPlanInput> => {
  const [profile, user] = await Promise.all([
    getProviderProfileCore(userId),
    getProviderUserRow(userId),
  ]);

  return {
    tier: profile?.tier ?? "FREE",
    planSource: profile?.planSource ?? null,
    isStudent: user?.isStudent ?? false,
    studentStatusVerified: user?.studentStatusVerified ?? false,
  };
});

export { getProviderPlanAccess };
