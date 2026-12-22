import { captureHostedShareUrl } from "@/records/lib/forms/capture-snapshot";
import { PUBLIC_STOREFRONT_HOST, publicStorefrontUrl } from "@/records/lib/share-link";
import { sanitizeAttributionField, UTM_FIELD_MAX, type StorefrontAttribution } from "./attribution";

export const CAMPAIGN_NAME_MAX = 120;

export const CAMPAIGN_PRESETS = [
  { id: "instagram", label: "Instagram", utmSource: "instagram", utmMedium: "social" },
  { id: "facebook", label: "Facebook", utmSource: "facebook", utmMedium: "social" },
  { id: "nextdoor", label: "Nextdoor", utmSource: "nextdoor", utmMedium: "social" },
  { id: "google", label: "Google", utmSource: "google", utmMedium: "cpc" },
  { id: "email", label: "Email", utmSource: "email", utmMedium: "email" },
  { id: "yard_sign", label: "Yard sign / QR", utmSource: "yard_sign", utmMedium: "offline" },
  { id: "truck", label: "Truck / vehicle", utmSource: "truck", utmMedium: "offline" },
  { id: "custom", label: "Custom", utmSource: "", utmMedium: "" },
] as const;

export type CampaignPresetId = (typeof CAMPAIGN_PRESETS)[number]["id"];

export type CampaignLinkAttribution = Pick<
  StorefrontAttribution,
  "utmSource" | "utmMedium" | "utmCampaign"
>;

/** Form identity for derived campaign URLs. Hosted `/f/[formId]` unless `hostPageUrl` is set. */
export type CampaignFormUrlTarget = {
  id: string;
  /** Absolute URL of the page hosting the embed. Never stored; used only to derive a URL. */
  hostPageUrl?: string | null;
};

export type FormCampaignLinkRecord = {
  id: string;
  name: string;
  utmSource: string;
  utmMedium: string | null;
  utmCampaign: string | null;
  createdAt: Date;
};

/** Slug-safe campaign token from a display name (spring lawn → spring_lawn). */
export function slugifyCampaignToken(name: string): string {
  return name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, UTM_FIELD_MAX);
}

function applyCampaignQueryParams(baseUrl: string, attribution: CampaignLinkAttribution): string {
  const url = new URL(baseUrl);
  const source = sanitizeAttributionField(attribution.utmSource, UTM_FIELD_MAX);
  const medium = sanitizeAttributionField(attribution.utmMedium, UTM_FIELD_MAX);
  const campaign = sanitizeAttributionField(attribution.utmCampaign, UTM_FIELD_MAX);
  if (source) url.searchParams.set("utm_source", source);
  if (medium) url.searchParams.set("utm_medium", medium);
  if (campaign) url.searchParams.set("utm_campaign", campaign);
  return url.toString();
}

export function buildCampaignStorefrontUrl(
  slug: string,
  attribution: CampaignLinkAttribution,
): string {
  return applyCampaignQueryParams(publicStorefrontUrl(slug), attribution);
}

/**
 * Live campaign URL for a capture form. Derived, never stored.
 * Hosted path is `/f/[formId]`. Pass `form.hostPageUrl` to stamp the same UTM
 * params onto the embed host page instead.
 */
export function buildCampaignFormUrl(
  form: CampaignFormUrlTarget,
  link: CampaignLinkAttribution,
): string {
  const hostPageUrl = form.hostPageUrl?.trim();
  if (hostPageUrl) {
    try {
      return applyCampaignQueryParams(hostPageUrl, link);
    } catch {
      // Invalid embed host: fall back to the Village hosted form URL.
    }
  }
  return applyCampaignQueryParams(captureHostedShareUrl(PUBLIC_STOREFRONT_HOST, form.id), link);
}

export function serializeFormCampaignLink(
  form: CampaignFormUrlTarget,
  link: FormCampaignLinkRecord,
) {
  return {
    id: link.id,
    name: link.name,
    utmSource: link.utmSource,
    utmMedium: link.utmMedium,
    utmCampaign: link.utmCampaign,
    createdAt: link.createdAt.toISOString(),
    url: buildCampaignFormUrl(form, {
      utmSource: link.utmSource,
      utmMedium: link.utmMedium,
      utmCampaign: link.utmCampaign,
    }),
  };
}

/** Empty-string dimensions for the by-source pageview unique key. */
export function utmDimensionOrEmpty(value: string | null | undefined): string {
  return sanitizeAttributionField(value, UTM_FIELD_MAX) ?? "";
}
