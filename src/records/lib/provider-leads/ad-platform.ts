import type { ProviderLeadSource } from "@/records/db/client";

export type AdPlatform = "facebook" | "instagram";

/** Which app a lead ad came from, read from the attribution the lead path stored. */
export function adPlatformOf(
  source: ProviderLeadSource,
  utmSource: string | null | undefined,
): AdPlatform | null {
  if (source !== "lead_ad") return null;
  const value = utmSource?.trim().toLowerCase();
  if (value === "facebook" || value === "fb") return "facebook";
  if (value === "instagram" || value === "ig") return "instagram";
  return null;
}

/**
 * A lead's source as the funnel counts it: a lead ad splits into "Facebook ad"
 * and "Instagram ad"; one whose app isn't known stays "Lead ad".
 */
export type FunnelSource = ProviderLeadSource | "facebook_ad" | "instagram_ad";

export function funnelSourceOf(
  source: ProviderLeadSource,
  utmSource: string | null | undefined,
): FunnelSource {
  const platform = adPlatformOf(source, utmSource);
  return platform ? `${platform}_ad` : source;
}
