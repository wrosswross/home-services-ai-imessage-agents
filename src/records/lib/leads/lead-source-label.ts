import type { StorefrontAttribution } from "@/records/lib/storefront/attribution";

/**
 * Readable lead source for the owner's new-lead text ("From Instagram ad
 * (spring-house-wash)."). Built from attribution that `parseAttributionInput`
 * already cleaned, so click ids and referrers have been folded into
 * utmSource / utmMedium (gclid -> google/cpc, fbclid -> facebook/social,
 * a google.com referrer -> google/organic).
 *
 * "Ad" needs a paid signal (a paid utm_medium, or gclid / msclkid, which only
 * ad clicks carry). fbclid alone is not one: Meta adds it to every outbound
 * link, organic posts included, so those read as "Facebook", not "Facebook ad".
 */

export type LeadSourceKind = "ad" | "search" | "social" | "referral" | "offline" | "direct" | "other";

export type LeadSourceSummary = {
  kind: LeadSourceKind;
  /** e.g. "Instagram ad", "Google search", "Nextdoor", "Direct". Max 40 chars. */
  label: string;
  /** utm_campaign as the owner named it. Omitted for direct visits. */
  campaign?: string;
};

type Platform = { name: string; organic: Exclude<LeadSourceKind, "ad" | "direct"> };

const PLATFORMS: Record<string, Platform> = {
  google: { name: "Google", organic: "search" },
  bing: { name: "Bing", organic: "search" },
  instagram: { name: "Instagram", organic: "social" },
  ig: { name: "Instagram", organic: "social" },
  facebook: { name: "Facebook", organic: "social" },
  fb: { name: "Facebook", organic: "social" },
  // Village's own Meta ads tag utm_source=meta; one ad set runs on both apps.
  meta: { name: "Facebook or Instagram", organic: "social" },
  tiktok: { name: "TikTok", organic: "social" },
  youtube: { name: "YouTube", organic: "social" },
  nextdoor: { name: "Nextdoor", organic: "social" },
  yelp: { name: "Yelp", organic: "referral" },
  email: { name: "Email", organic: "other" },
  yard_sign: { name: "Yard sign", organic: "offline" },
  door_hanger: { name: "Door hanger", organic: "offline" },
  truck: { name: "Truck sign", organic: "offline" },
};

const PAID_MEDIUM =
  /^(cpc|ppc|cpm|cpv|paid|paid[_-]?social|paidsocial|paid[_-]?search|ads?|display|sponsored|retargeting)$/i;

const LABEL_MAX = 40;
const CAMPAIGN_MAX = 100;

function isPaid(attribution: Pick<StorefrontAttribution, "utmMedium">): boolean {
  const medium = attribution.utmMedium?.trim() ?? "";
  return PAID_MEDIUM.test(medium) || /paid/i.test(medium);
}

/** "spring_lawn" -> "Spring lawn" for sources we do not know by name. */
function readableUnknownSource(source: string): string {
  const words = source.replace(/[_+-]+/g, " ").replace(/\s+/g, " ").trim();
  if (!words) return "";
  return (words.charAt(0).toUpperCase() + words.slice(1)).slice(0, LABEL_MAX - 3).trim();
}

function referrerHost(referrerUrl: string | null): string | null {
  if (!referrerUrl) return null;
  try {
    const host = new URL(referrerUrl).hostname.toLowerCase().replace(/^www\./, "");
    return host ? host.slice(0, LABEL_MAX) : null;
  } catch {
    return null;
  }
}

export function describeLeadSource(
  attribution: Pick<StorefrontAttribution, "utmSource" | "utmMedium" | "utmCampaign" | "referrerUrl">,
): LeadSourceSummary {
  const campaign = attribution.utmCampaign?.trim().slice(0, CAMPAIGN_MAX) || undefined;
  const withCampaign = (summary: Omit<LeadSourceSummary, "campaign">): LeadSourceSummary =>
    campaign ? { ...summary, campaign } : summary;

  const source = attribution.utmSource?.trim().toLowerCase() ?? "";
  if (source) {
    const paid = isPaid(attribution);
    const platform = PLATFORMS[source];
    if (platform) {
      if (paid) return withCampaign({ kind: "ad", label: `${platform.name} ad` });
      const label = platform.organic === "search" ? `${platform.name} search` : platform.name;
      return withCampaign({ kind: platform.organic, label });
    }
    const readable = readableUnknownSource(source);
    if (readable) {
      return withCampaign(
        paid ? { kind: "ad", label: `${readable} ad` } : { kind: "other", label: readable },
      );
    }
  }

  const host = referrerHost(attribution.referrerUrl);
  if (host) return withCampaign({ kind: "referral", label: host });

  if (campaign) return { kind: "other", label: "Campaign link", campaign };
  return { kind: "direct", label: "Direct" };
}
