import "server-only";

/**
 * Who sees Meta lead ads before Meta's App Review passes (decision 19): only
 * provider profile ids in META_LEAD_ADS_PROVIDER_PROFILE_IDS (comma-separated
 * UUIDs, server only), the same pattern as AUTOPAY_PROVIDER_PROFILE_IDS. No
 * pilot businesses: the list is Avery's own account. Empty list, nobody.
 *
 * Every Meta connect route checks this on the server; the Get work row learns
 * it from GET /api/meta/connection, never from the env itself.
 * After review it opens to every Pro business (a later slice).
 */
export function metaLeadAdsProviderIds(): ReadonlySet<string> {
  return new Set(
    (process.env.META_LEAD_ADS_PROVIDER_PROFILE_IDS ?? "")
      .split(",")
      .map((entry) => entry.trim().toLowerCase())
      .filter((entry) => entry.length > 0),
  );
}

export function isMetaLeadAdsOnForProvider(providerProfileId: string): boolean {
  return metaLeadAdsProviderIds().has(providerProfileId.trim().toLowerCase());
}
