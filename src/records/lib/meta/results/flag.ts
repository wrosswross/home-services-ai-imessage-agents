import "server-only";

import { isMetaLeadAdsOnForProvider } from "@/records/lib/meta/rollout";

/**
 * Results back to Meta stay off until counsel approves the privacy
 * policy line: META_CAPI_ENABLED (server only) must be "true" or "1". Off, the
 * drawer shows no switch and nothing is sent. On, it still reaches only the
 * providers on META_LEAD_ADS_PROVIDER_PROFILE_IDS. Read per call so tests can stub env.
 */
export function isMetaResultsEnabled(): boolean {
  const raw = process.env.META_CAPI_ENABLED?.trim().toLowerCase();
  return raw === "true" || raw === "1";
}

export function isMetaResultsOnForProvider(providerProfileId: string): boolean {
  return isMetaResultsEnabled() && isMetaLeadAdsOnForProvider(providerProfileId);
}
