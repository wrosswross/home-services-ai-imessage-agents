import "server-only";

import type { ProviderTier } from "@/records/db/client";

import { hasProviderPlanFeature } from "@/records/lib/tier/features";

/**
 * Who sees QuickBooks while it is built and before Intuit's production
 * review: only provider profile ids in QBO_PROVIDER_PROFILE_IDS
 * (comma-separated UUIDs, server only), the same pattern as
 * AUTOPAY_PROVIDER_PROFILE_IDS. Empty list, nobody. The plan must include
 * QuickBooks too (Pro).
 *
 * Client screens never read the env: they learn it from
 * GET /api/quickbooks/connection, which answers 404 when it's off.
 */
export function quickBooksProviderIds(): ReadonlySet<string> {
  return new Set(
    (process.env.QBO_PROVIDER_PROFILE_IDS ?? "")
      .split(",")
      .map((entry) => entry.trim().toLowerCase())
      .filter((entry) => entry.length > 0),
  );
}

export function isQuickBooksRolledOutForProvider(providerProfileId: string): boolean {
  return quickBooksProviderIds().has(providerProfileId.trim().toLowerCase());
}

/** Both gates: on the allowlist and the plan includes QuickBooks (Pro). */
export function isQuickBooksOnForProvider(provider: {
  id: string;
  tier: ProviderTier;
  planSource: string | null;
}): boolean {
  return (
    isQuickBooksRolledOutForProvider(provider.id) &&
    hasProviderPlanFeature({ tier: provider.tier, planSource: provider.planSource }, "quickbooks")
  );
}
