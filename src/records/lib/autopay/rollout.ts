import "server-only";

import type { ProviderTier } from "@/records/db/client";

import { isFeatureFlagEnabled } from "@/records/lib/flags/flags";
import { hasProviderPlanFeature } from "@/records/lib/tier/features";

/**
 * Who autopay is live for. Two rollout gates, either
 * one enough: the global NEXT_PUBLIC_FLAG_AUTOPAY, or the provider's profile
 * id in AUTOPAY_PROVIDER_PROFILE_IDS (comma-separated UUIDs, server only).
 * The plan entitlement (`autopay`, Lite and Pro) still has to allow it too.
 *
 * The list is a server env var on purpose: client screens never read it. They
 * get the signed-in provider's answer from GET /api/usage (`autopayOn`), and
 * public pages decide from the plan's provider on the server. With the flag
 * off and the list empty, every check here answers exactly as the flag alone
 * did before.
 *
 * The messaging side mirrors this rule with the same env var name.
 */

/** Profile ids allowlisted for the autopay pilot, lowercased. Read per call so tests can stub env. */
export function autopayPilotProviderIds(): ReadonlySet<string> {
  return new Set(
    (process.env.AUTOPAY_PROVIDER_PROFILE_IDS ?? "")
      .split(",")
      .map((entry) => entry.trim().toLowerCase())
      .filter((entry) => entry.length > 0),
  );
}

/**
 * True when autopay is live for anyone: the global flag, or at least one
 * pilot provider. Lets callers that can't name a provider yet (before a token
 * is read) keep today's early refusal when nobody has it.
 */
export function isAutopayRolledOutForAnyone(): boolean {
  return isFeatureFlagEnabled("autopay") || autopayPilotProviderIds().size > 0;
}

/** The rollout gate alone (no plan check): the global flag, or this provider is in the pilot list. */
export function isAutopayRolledOutForProvider(providerProfileId: string): boolean {
  if (isFeatureFlagEnabled("autopay")) return true;
  return autopayPilotProviderIds().has(providerProfileId.trim().toLowerCase());
}

/** Both gates: rolled out for this provider and their plan includes autopay. Every server gate uses this. */
export function isAutopayOnForProvider(provider: {
  id: string;
  tier: ProviderTier;
  planSource: string | null;
}): boolean {
  return (
    isAutopayRolledOutForProvider(provider.id) &&
    hasProviderPlanFeature({ tier: provider.tier, planSource: provider.planSource }, "autopay")
  );
}
