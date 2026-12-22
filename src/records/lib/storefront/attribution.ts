import { z } from "zod";

/**
 * Storefront marketing attribution (UTM + referrer + click / form grain).
 *
 * Query-string values are attacker-controllable: always sanitize through
 * `sanitizeAttributionField` / `parseAttributionInput` before persisting or
 * displaying. Never interpolate raw values into HTML or SQL.
 */

export const UTM_FIELD_MAX = 200;
export const REFERRER_URL_MAX = 2000;

/**
 * Host-page query keys forwarded into the capture-form iframe.
 * Same UTM + click-id keys `captureStorefrontAttributionFromWindow` reads.
 * `parseAttributionInput` remains the only parser; this list only copies.
 */
export const ATTRIBUTION_FORWARD_SEARCH_KEYS = [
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

export type AttributionForwardSearchKey = (typeof ATTRIBUTION_FORWARD_SEARCH_KEYS)[number];

export const ATTRIBUTION_SESSION_KEY = "village:storefront-attribution";
export const ATTRIBUTION_LATEST_SESSION_KEY = "village:storefront-attribution-latest";

export interface StorefrontAttribution {
  utmSource: string | null;
  utmMedium: string | null;
  utmCampaign: string | null;
  referrerUrl: string | null;
  utmContent: string | null;
  utmTerm: string | null;
  landingPage: string | null;
  clickId: string | null;
  formId: string | null;
  publishedVersionId: string | null;
}

export const emptyAttribution = (): StorefrontAttribution => ({
  utmSource: null,
  utmMedium: null,
  utmCampaign: null,
  referrerUrl: null,
  utmContent: null,
  utmTerm: null,
  landingPage: null,
  clickId: null,
  formId: null,
  publishedVersionId: null,
});

/** Cap length, strip control chars, treat empty as null. */
export function sanitizeAttributionField(value: unknown, maxLen: number): string | null {
  if (typeof value !== "string") return null;
   
  const cleaned = value.replace(/[\u0000-\u001F\u007F]/g, "").trim();
  if (!cleaned) return null;
  return cleaned.slice(0, maxLen);
}

/**
 * Click-id → source/medium when utm_source is absent.
 * Keys match CAMPAIGN_PRESETS (google/cpc, facebook/social). Bing and TikTok
 * are included only because msclkid and ttclid already exist on this parser.
 * A generic `clickId` with no named param cannot recover the provider.
 */
export const DERIVED_CLICK_SOURCES = {
  gclid: { source: "google", medium: "cpc" },
  fbclid: { source: "facebook", medium: "social" },
  msclkid: { source: "bing", medium: "cpc" },
  ttclid: { source: "tiktok", medium: "social" },
} as const;

export type DerivedSourceMedium = { source: string; medium: string };

function derivedSourceFromNamedClickId(input: {
  gclid: string | null;
  fbclid: string | null;
  msclkid: string | null;
  ttclid: string | null;
}): DerivedSourceMedium | null {
  if (input.gclid) return DERIVED_CLICK_SOURCES.gclid;
  if (input.fbclid) return DERIVED_CLICK_SOURCES.fbclid;
  if (input.msclkid) return DERIVED_CLICK_SOURCES.msclkid;
  if (input.ttclid) return DERIVED_CLICK_SOURCES.ttclid;
  return null;
}

function referrerHostname(referrerUrl: string): string | null {
  try {
    const host = new URL(referrerUrl).hostname.trim().toLowerCase().replace(/\.$/, "");
    return host.replace(/^www\./, "") || null;
  } catch {
    return null;
  }
}

function hostMatches(host: string, apex: string): boolean {
  return host === apex || host.endsWith(`.${apex}`);
}

/**
 * Named referrer hosts from the Get work spec: Google organic, Facebook,
 * Nextdoor, Yelp. Unrecognized hosts stay Direct / unknown. Instagram, Bing,
 * and TikTok are not inferred from referrer (no spec host list; TikTok/Bing
 * only apply when their click ids are present).
 */
export function derivedSourceFromReferrer(referrerUrl: string | null): DerivedSourceMedium | null {
  if (!referrerUrl) return null;
  const host = referrerHostname(referrerUrl);
  if (!host) return null;
  if (host === "google.com" || host.endsWith(".google.com") || /^google\.[a-z]{2,3}(?:\.[a-z]{2})?$/.test(host)) {
    return { source: "google", medium: "organic" };
  }
  if (hostMatches(host, "facebook.com") || host === "fb.com") {
    return { source: "facebook", medium: "social" };
  }
  if (hostMatches(host, "nextdoor.com")) {
    return { source: "nextdoor", medium: "social" };
  }
  if (hostMatches(host, "yelp.com")) {
    return { source: "yelp", medium: "referral" };
  }
  return null;
}

export function parseAttributionInput(raw: {
  utmSource?: unknown;
  utmMedium?: unknown;
  utmCampaign?: unknown;
  referrerUrl?: unknown;
  utmContent?: unknown;
  utmTerm?: unknown;
  landingPage?: unknown;
  clickId?: unknown;
  formId?: unknown;
  publishedVersionId?: unknown;
  utm_source?: unknown;
  utm_medium?: unknown;
  utm_campaign?: unknown;
  referrer_url?: unknown;
  utm_content?: unknown;
  utm_term?: unknown;
  landing_page?: unknown;
  click_id?: unknown;
  gclid?: unknown;
  fbclid?: unknown;
  msclkid?: unknown;
  ttclid?: unknown;
  form_id?: unknown;
  published_version_id?: unknown;
}): StorefrontAttribution {
  const explicitSource = sanitizeAttributionField(raw.utmSource ?? raw.utm_source, UTM_FIELD_MAX);
  const explicitMedium = sanitizeAttributionField(raw.utmMedium ?? raw.utm_medium, UTM_FIELD_MAX);
  const referrerUrl = sanitizeAttributionField(raw.referrerUrl ?? raw.referrer_url, REFERRER_URL_MAX);
  const gclid = sanitizeAttributionField(raw.gclid, UTM_FIELD_MAX);
  const fbclid = sanitizeAttributionField(raw.fbclid, UTM_FIELD_MAX);
  const msclkid = sanitizeAttributionField(raw.msclkid, UTM_FIELD_MAX);
  const ttclid = sanitizeAttributionField(raw.ttclid, UTM_FIELD_MAX);
  const clickId =
    sanitizeAttributionField(raw.clickId ?? raw.click_id, UTM_FIELD_MAX) ??
    gclid ??
    fbclid ??
    msclkid ??
    ttclid;

  // Explicit UTM source wins. Else named click id, else classified referrer.
  let utmSource = explicitSource;
  let utmMedium = explicitMedium;
  if (!utmSource) {
    const derived =
      derivedSourceFromNamedClickId({ gclid, fbclid, msclkid, ttclid }) ??
      derivedSourceFromReferrer(referrerUrl);
    if (derived) {
      utmSource = derived.source;
      if (!utmMedium) utmMedium = derived.medium;
    }
  }

  return {
    utmSource,
    utmMedium,
    utmCampaign: sanitizeAttributionField(raw.utmCampaign ?? raw.utm_campaign, UTM_FIELD_MAX),
    referrerUrl,
    utmContent: sanitizeAttributionField(raw.utmContent ?? raw.utm_content, UTM_FIELD_MAX),
    utmTerm: sanitizeAttributionField(raw.utmTerm ?? raw.utm_term, UTM_FIELD_MAX),
    landingPage: sanitizeAttributionField(raw.landingPage ?? raw.landing_page, REFERRER_URL_MAX),
    clickId,
    formId: sanitizeAttributionField(raw.formId ?? raw.form_id, UTM_FIELD_MAX),
    publishedVersionId: sanitizeAttributionField(
      raw.publishedVersionId ?? raw.published_version_id,
      UTM_FIELD_MAX,
    ),
  };
}

/** Zod fields for API bodies (optional; empty → omitted after parse). */
export const attributionBodySchema = z.object({
  utmSource: z.string().max(UTM_FIELD_MAX).optional(),
  utmMedium: z.string().max(UTM_FIELD_MAX).optional(),
  utmCampaign: z.string().max(UTM_FIELD_MAX).optional(),
  referrerUrl: z.string().max(REFERRER_URL_MAX).optional(),
  utmContent: z.string().max(UTM_FIELD_MAX).optional(),
  utmTerm: z.string().max(UTM_FIELD_MAX).optional(),
  landingPage: z.string().max(REFERRER_URL_MAX).optional(),
  clickId: z.string().max(UTM_FIELD_MAX).optional(),
  gclid: z.string().max(UTM_FIELD_MAX).optional(),
  fbclid: z.string().max(UTM_FIELD_MAX).optional(),
  msclkid: z.string().max(UTM_FIELD_MAX).optional(),
  ttclid: z.string().max(UTM_FIELD_MAX).optional(),
  formId: z.string().max(UTM_FIELD_MAX).optional(),
  publishedVersionId: z.string().max(UTM_FIELD_MAX).optional(),
});

/**
 * Discrete last-touch columns on CaptureFormSubmission.
 * landingPage and formId stay on their own fields (formId is the capture form).
 */
export type SubmissionAttributionColumns = {
  utmSource: string | null;
  utmMedium: string | null;
  utmCampaign: string | null;
  utmContent: string | null;
  utmTerm: string | null;
  referrerUrl: string | null;
  clickId: string | null;
};

export function toSubmissionAttributionColumns(
  attribution: StorefrontAttribution,
): SubmissionAttributionColumns {
  return {
    utmSource: attribution.utmSource,
    utmMedium: attribution.utmMedium,
    utmCampaign: attribution.utmCampaign,
    utmContent: attribution.utmContent,
    utmTerm: attribution.utmTerm,
    referrerUrl: attribution.referrerUrl,
    clickId: attribution.clickId,
  };
}

/**
 * Prisma-ready spread for Lead / Booking create.
 */
export function toPrismaAttribution(attribution: StorefrontAttribution): {
  utmSource: string | null;
  utmMedium: string | null;
  utmCampaign: string | null;
  referrerUrl: string | null;
  utmContent: string | null;
  utmTerm: string | null;
  landingPage: string | null;
  clickId: string | null;
  formId: string | null;
} {
  return {
    ...toSubmissionAttributionColumns(attribution),
    landingPage: attribution.landingPage,
    formId: isUuid(attribution.formId) ? attribution.formId : null,
  };
}

function isUuid(value: string | null): value is string {
  return Boolean(
    value &&
      /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value),
  );
}

export function hasAnyAttribution(a: StorefrontAttribution): boolean {
  return Boolean(
    a.utmSource ||
      a.utmMedium ||
      a.utmCampaign ||
      a.referrerUrl ||
      a.utmContent ||
      a.utmTerm ||
      a.landingPage ||
      a.clickId ||
      a.formId,
  );
}

/**
 * Copy UTM + click-id params from a host page onto a target query.
 * Does not parse values; `parseAttributionInput` still sanitizes on capture.
 */
export function copyAttributionSearchParams(
  sourceSearch: string | URLSearchParams,
  target: URLSearchParams = new URLSearchParams(),
): URLSearchParams {
  const source =
    typeof sourceSearch === "string" ? new URLSearchParams(sourceSearch) : sourceSearch;
  for (const key of ATTRIBUTION_FORWARD_SEARCH_KEYS) {
    const value = source.get(key);
    if (value) target.set(key, value);
  }
  return target;
}

/**
 * Read UTM params from the current URL and document.referrer.
 * Safe to call only in the browser.
 */
export function captureStorefrontAttributionFromWindow(
  win: {
    location: { search: string; href?: string; pathname?: string };
    document: { referrer: string };
  } = window,
): StorefrontAttribution {
  const params = new URLSearchParams(win.location.search);
  const forwarded: Record<string, string | null> = {};
  for (const key of ATTRIBUTION_FORWARD_SEARCH_KEYS) {
    forwarded[key] = params.get(key);
  }
  return parseAttributionInput({
    ...forwarded,
    referrer_url: win.document.referrer || null,
    landing_page: win.location.href ?? null,
    form_id: params.get("form_id"),
    published_version_id: params.get("version"),
  });
}

function writeAttribution(
  key: string,
  attribution: StorefrontAttribution,
  storage: Pick<Storage, "getItem" | "setItem"> | null,
): void {
  if (!storage || !hasAnyAttribution(attribution)) return;
  try {
    storage.setItem(key, JSON.stringify(attribution));
  } catch {
    // sessionStorage may be blocked (private mode)
  }
}

/**
 * Persist first-touch attribution for the browser session so SPA navigation
 * away from the landing URL still carries UTMs into lead/booking submits.
 * Latest-touch is overwritten on every call that has new grain.
 */
export function rememberStorefrontAttribution(
  attribution: StorefrontAttribution,
  storage: Pick<Storage, "getItem" | "setItem"> | null = typeof sessionStorage !== "undefined"
    ? sessionStorage
    : null,
): StorefrontAttribution {
  if (!storage) return attribution;
  try {
    if (hasAnyAttribution(attribution)) {
      writeAttribution(ATTRIBUTION_LATEST_SESSION_KEY, attribution, storage);
    }
    const existingRaw = storage.getItem(ATTRIBUTION_SESSION_KEY);
    if (existingRaw) {
      const existing = parseAttributionInput(JSON.parse(existingRaw) as Record<string, unknown>);
      if (hasAnyAttribution(existing)) return existing;
    }
    writeAttribution(ATTRIBUTION_SESSION_KEY, attribution, storage);
  } catch {
    // sessionStorage may be blocked (private mode); fall through
  }
  return attribution;
}

export function loadRememberedAttribution(
  storage: Pick<Storage, "getItem"> | null = typeof sessionStorage !== "undefined"
    ? sessionStorage
    : null,
): StorefrontAttribution {
  if (!storage) return emptyAttribution();
  try {
    const raw = storage.getItem(ATTRIBUTION_SESSION_KEY);
    if (!raw) return emptyAttribution();
    return parseAttributionInput(JSON.parse(raw) as Record<string, unknown>);
  } catch {
    return emptyAttribution();
  }
}

export function loadLatestAttribution(
  storage: Pick<Storage, "getItem"> | null = typeof sessionStorage !== "undefined"
    ? sessionStorage
    : null,
): StorefrontAttribution {
  if (!storage) return emptyAttribution();
  try {
    const raw = storage.getItem(ATTRIBUTION_LATEST_SESSION_KEY);
    if (!raw) return emptyAttribution();
    return parseAttributionInput(JSON.parse(raw) as Record<string, unknown>);
  } catch {
    return emptyAttribution();
  }
}

/**
 * First-touch stays the remembered session grain. Latest-touch is the fresh
 * capture written on this page load (UTM, landing, form id).
 */
export function resolveFirstAndLatestAttribution(
  fresh: StorefrontAttribution,
  storage: Pick<Storage, "getItem" | "setItem"> | null = typeof sessionStorage !== "undefined"
    ? sessionStorage
    : null,
): { firstTouch: StorefrontAttribution; latestTouch: StorefrontAttribution } {
  const firstTouch = rememberStorefrontAttribution(fresh, storage);
  const latestTouch = loadLatestAttribution(storage);
  return {
    firstTouch,
    latestTouch: hasAnyAttribution(latestTouch) ? latestTouch : firstTouch,
  };
}

/** Sparse JSON object for canonical / submission firstTouch and latestTouch. */
export function attributionAsRecord(
  attribution: StorefrontAttribution,
): Record<string, string | null> {
  return {
    utmSource: attribution.utmSource,
    utmMedium: attribution.utmMedium,
    utmCampaign: attribution.utmCampaign,
    referrerUrl: attribution.referrerUrl,
    utmContent: attribution.utmContent,
    utmTerm: attribution.utmTerm,
    landingPage: attribution.landingPage,
    clickId: attribution.clickId,
    formId: attribution.formId,
    publishedVersionId: attribution.publishedVersionId,
  };
}

/**
 * Payload fragment to merge into storefront lead/booking POST bodies.
 * Only includes defined (non-null) keys so JSON stays sparse.
 */
export function attributionToRequestPayload(
  attribution: StorefrontAttribution,
): Record<string, string> {
  const out: Record<string, string> = {};
  if (attribution.utmSource) out.utmSource = attribution.utmSource;
  if (attribution.utmMedium) out.utmMedium = attribution.utmMedium;
  if (attribution.utmCampaign) out.utmCampaign = attribution.utmCampaign;
  if (attribution.referrerUrl) out.referrerUrl = attribution.referrerUrl;
  if (attribution.utmContent) out.utmContent = attribution.utmContent;
  if (attribution.utmTerm) out.utmTerm = attribution.utmTerm;
  if (attribution.landingPage) out.landingPage = attribution.landingPage;
  if (attribution.clickId) out.clickId = attribution.clickId;
  if (attribution.formId) out.formId = attribution.formId;
  if (attribution.publishedVersionId) out.publishedVersionId = attribution.publishedVersionId;
  return out;
}
