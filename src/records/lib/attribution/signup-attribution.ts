import { z } from "zod";

import {
  REFERRER_URL_MAX,
  UTM_FIELD_MAX,
  parseAttributionInput,
  sanitizeAttributionField,
} from "@/records/lib/storefront/attribution";

/**
 * Provider signup attribution: which ad, trade page, or link brought a new
 * operator to Village.
 *
 * The middleware writes this cookie on the first page view that carries
 * marketing params (UTMs, click ids, or our own trade/ref/magnet). It survives
 * the footer-lock redirect, the trip through /signup, and phone verification,
 * so the account-creation routes can read it server-side and store it on the
 * account. A URL with no marketing params leaves the cookie alone, which keeps
 * the most recent ad click as the source rather than a later direct visit.
 *
 * Edge-safe: imported by middleware, so no server-only or Prisma imports here.
 */

export const SIGNUP_ATTRIBUTION_COOKIE = "village-attribution";
/** 90 days: long enough to cover "saw the ad Friday, signed up next week". */
export const SIGNUP_ATTRIBUTION_MAX_AGE_SECONDS = 60 * 60 * 24 * 90;
/** Browsers cap a cookie near 4 KB; stay well under it. */
const COOKIE_VALUE_MAX = 3000;

/** Our own landing-page params, alongside UTMs and click ids. */
const MARKETING_PARAM_KEYS = ["trade", "ref", "magnet"] as const;

const AD_PARAM_KEYS = [
  "utm_source",
  "utm_medium",
  "utm_campaign",
  "utm_content",
  "utm_term",
  "gclid",
  "fbclid",
  "msclkid",
  "ttclid",
] as const;

/** Lowercase slug, the only shape trade/ref/magnet values ever take. */
const SLUG = /^[a-z0-9][a-z0-9_-]{0,47}$/;

export type SignupChannel = "web" | "google" | "text" | "claude";

const attributionSchema = z.object({
  v: z.literal(1),
  trade: z.string().regex(SLUG).nullable(),
  ref: z.string().regex(SLUG).nullable(),
  magnet: z.string().regex(SLUG).nullable(),
  utmSource: z.string().max(UTM_FIELD_MAX).nullable(),
  utmMedium: z.string().max(UTM_FIELD_MAX).nullable(),
  utmCampaign: z.string().max(UTM_FIELD_MAX).nullable(),
  utmContent: z.string().max(UTM_FIELD_MAX).nullable(),
  utmTerm: z.string().max(UTM_FIELD_MAX).nullable(),
  fbclid: z.string().max(UTM_FIELD_MAX).nullable(),
  gclid: z.string().max(UTM_FIELD_MAX).nullable(),
  clickId: z.string().max(UTM_FIELD_MAX).nullable(),
  referrerUrl: z.string().max(REFERRER_URL_MAX).nullable(),
  landingPage: z.string().max(REFERRER_URL_MAX).nullable(),
  capturedAt: z.string().datetime(),
});

export type SignupAttribution = z.infer<typeof attributionSchema>;

function slugParam(value: string | null): string | null {
  if (!value) return null;
  const v = value.trim().toLowerCase();
  return SLUG.test(v) ? v : null;
}

/** True when the URL carries anything worth remembering. */
export function hasSignupAttributionParams(searchParams: URLSearchParams): boolean {
  return [...MARKETING_PARAM_KEYS, ...AD_PARAM_KEYS].some((k) => {
    const v = searchParams.get(k);
    return v !== null && v.trim().length > 0;
  });
}

/**
 * Builds attribution from a page request. Returns null when the URL has no
 * marketing params, so callers never overwrite a real ad click with nothing.
 * Same-site referrers are dropped: they say nothing about where someone came from.
 */
export function signupAttributionFromRequest(input: {
  searchParams: URLSearchParams;
  pathname: string;
  referrer: string | null;
  selfHost: string;
  now?: Date;
}): SignupAttribution | null {
  const { searchParams, pathname, referrer, selfHost } = input;
  if (!hasSignupAttributionParams(searchParams)) return null;

  let externalReferrer: string | null = null;
  if (referrer) {
    try {
      if (new URL(referrer).host !== selfHost) externalReferrer = referrer;
    } catch {
      externalReferrer = null;
    }
  }

  const get = (k: string) => searchParams.get(k);
  const parsed = parseAttributionInput({
    utm_source: get("utm_source"),
    utm_medium: get("utm_medium"),
    utm_campaign: get("utm_campaign"),
    utm_content: get("utm_content"),
    utm_term: get("utm_term"),
    gclid: get("gclid"),
    fbclid: get("fbclid"),
    msclkid: get("msclkid"),
    ttclid: get("ttclid"),
    referrer_url: externalReferrer,
    landing_page: pathname,
  });

  return {
    v: 1,
    trade: slugParam(get("trade")),
    ref: slugParam(get("ref")),
    magnet: slugParam(get("magnet")),
    utmSource: parsed.utmSource,
    utmMedium: parsed.utmMedium,
    utmCampaign: parsed.utmCampaign,
    utmContent: parsed.utmContent,
    utmTerm: parsed.utmTerm,
    // Kept apart from clickId: Meta's Conversions API needs the raw fbclid.
    fbclid: sanitizeAttributionField(get("fbclid"), UTM_FIELD_MAX),
    gclid: sanitizeAttributionField(get("gclid"), UTM_FIELD_MAX),
    clickId: parsed.clickId,
    referrerUrl: parsed.referrerUrl,
    landingPage: parsed.landingPage,
    capturedAt: (input.now ?? new Date()).toISOString(),
  };
}

/**
 * Combines a new capture with the cookie already set. A click from our own
 * page (landing to /signup) carries the same ad params forward, so it fills
 * gaps but keeps the original landing page, referrer, and first-seen time.
 * A visit from anywhere else is a new touch and replaces the cookie.
 */
export function mergeSignupAttribution(
  existing: SignupAttribution | null,
  incoming: SignupAttribution,
  isInternalHop: boolean,
): SignupAttribution {
  if (!existing || !isInternalHop) return incoming;
  const pick = <K extends keyof SignupAttribution>(k: K): SignupAttribution[K] =>
    (incoming[k] ?? existing[k]) as SignupAttribution[K];
  return {
    v: 1,
    trade: pick("trade"),
    ref: pick("ref"),
    magnet: pick("magnet"),
    utmSource: pick("utmSource"),
    utmMedium: pick("utmMedium"),
    utmCampaign: pick("utmCampaign"),
    utmContent: pick("utmContent"),
    utmTerm: pick("utmTerm"),
    fbclid: pick("fbclid"),
    gclid: pick("gclid"),
    clickId: pick("clickId"),
    referrerUrl: existing.referrerUrl,
    landingPage: existing.landingPage ?? incoming.landingPage,
    capturedAt: existing.capturedAt,
  };
}

/**
 * Cookie value. Plain JSON: Next's cookie API URL-encodes on write and decodes
 * on read, so encoding here too would triple the size.
 */
export function serializeSignupAttribution(a: SignupAttribution): string | null {
  const value = JSON.stringify(a);
  return encodeURIComponent(value).length <= COOKIE_VALUE_MAX ? value : null;
}

/** Reads the cookie. Anything malformed or tampered with reads as no attribution. */
export function parseSignupAttributionCookie(
  raw: string | null | undefined,
): SignupAttribution | null {
  if (!raw) return null;
  for (const candidate of [raw, safeDecode(raw)]) {
    if (candidate === null) continue;
    try {
      const result = attributionSchema.safeParse(JSON.parse(candidate));
      if (result.success) return result.data;
    } catch {
      // try the next form
    }
  }
  return null;
}

function safeDecode(raw: string): string | null {
  try {
    return decodeURIComponent(raw);
  } catch {
    return null;
  }
}

/**
 * Person properties for PostHog `$set_once`, so the first signup source sticks
 * to the person even if they sign in again later from somewhere else.
 */
export function signupPersonProperties(
  channel: SignupChannel,
  a: SignupAttribution | null,
  adKeyword: string | null = null,
): Record<string, string> {
  const props: Record<string, string> = { signup_channel: channel };
  const add = (key: string, value: string | null | undefined) => {
    if (value) props[key] = value;
  };
  add("signup_ad_keyword", adKeyword);
  add("signup_trade", a?.trade);
  add("signup_ref", a?.ref);
  add("signup_magnet", a?.magnet);
  add("signup_utm_source", a?.utmSource);
  add("signup_utm_medium", a?.utmMedium);
  add("signup_utm_campaign", a?.utmCampaign);
  add("signup_utm_content", a?.utmContent);
  add("signup_landing_page", a?.landingPage);
  return props;
}
