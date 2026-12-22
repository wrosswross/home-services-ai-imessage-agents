// Meta lead ads rollout: META_LEAD_ADS_PROVIDER_PROFILE_IDS mirrors
// Village's list of the same name. The tenant id is the provider_profiles id,
// so the list holds the same ids on both sides. Village also answers 404 to
// anyone off its list, so this only keeps the tools out of Vinny's sight.

import { env } from "@/lib/env";

export function isMetaLeadAdsOnForTenant(tenantId: string): boolean {
  const ids = (env.META_LEAD_ADS_PROVIDER_PROFILE_IDS ?? "")
    .split(",")
    .map((entry) => entry.trim().toLowerCase())
    .filter((entry) => entry.length > 0);
  return ids.includes(tenantId.trim().toLowerCase());
}
