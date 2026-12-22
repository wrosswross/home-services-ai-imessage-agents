import { describe, expect, it } from "vitest";
import {
  ATTRIBUTION_SESSION_KEY,
  captureStorefrontAttributionFromWindow,
  emptyAttribution,
  hasAnyAttribution,
  parseAttributionInput,
  rememberStorefrontAttribution,
  sanitizeAttributionField,
  toPrismaAttribution,
  toSubmissionAttributionColumns,
  UTM_FIELD_MAX,
  attributionToRequestPayload,
} from "@/records/lib/storefront/attribution";

describe("sanitizeAttributionField", () => {
  it("returns null for non-strings and blanks", () => {
    expect(sanitizeAttributionField(null, 200)).toBeNull();
    expect(sanitizeAttributionField("  ", 200)).toBeNull();
  });

  it("strips control characters and caps length", () => {
    expect(sanitizeAttributionField("google\u0000ads", 200)).toBe("googleads");
    expect(sanitizeAttributionField("x".repeat(300), UTM_FIELD_MAX)?.length).toBe(UTM_FIELD_MAX);
  });
});

describe("parseAttributionInput", () => {
  it("accepts camelCase and snake_case keys", () => {
    expect(
      parseAttributionInput({
        utm_source: "instagram",
        utmMedium: "social",
        utm_campaign: "spring",
        referrer_url: "https://example.com/ref",
      }),
    ).toEqual({
      utmSource: "instagram",
      utmMedium: "social",
      utmCampaign: "spring",
      referrerUrl: "https://example.com/ref",
      utmContent: null,
      utmTerm: null,
      landingPage: null,
      clickId: null,
      formId: null,
      publishedVersionId: null,
    });
  });
});

describe("toPrismaAttribution / payload", () => {
  it("spreads nullable prisma fields", () => {
    const a = parseAttributionInput({ utmSource: "fb" });
    expect(toPrismaAttribution(a)).toEqual({
      utmSource: "fb",
      utmMedium: null,
      utmCampaign: null,
      referrerUrl: null,
      utmContent: null,
      utmTerm: null,
      landingPage: null,
      clickId: null,
      formId: null,
    });
  });

  it("omits nulls from request payload", () => {
    expect(attributionToRequestPayload(emptyAttribution())).toEqual({});
    expect(attributionToRequestPayload(parseAttributionInput({ utm_source: "tiktok" }))).toEqual({
      utmSource: "tiktok",
    });
  });

  it("projects last-touch columns without landingPage or formId", () => {
    const a = parseAttributionInput({
      utmSource: "nextdoor",
      landingPage: "https://example.com/f",
      formId: "11111111-1111-4111-8111-111111111111",
      clickId: "abc",
    });
    expect(toSubmissionAttributionColumns(a)).toEqual({
      utmSource: "nextdoor",
      utmMedium: null,
      utmCampaign: null,
      utmContent: null,
      utmTerm: null,
      referrerUrl: null,
      clickId: "abc",
    });
  });
});

describe("expanded attribution grain", () => {
  it("parses content, term, click ids, landing page, and form pin", () => {
    expect(
      parseAttributionInput({
        utm_content: "reel-12",
        utm_term: "lawn",
        gclid: "abc",
        landing_page: "https://example.com/book",
        form_id: "11111111-1111-4111-8111-111111111111",
        published_version_id: "ver-1",
      }),
    ).toMatchObject({
      utmSource: "google",
      utmMedium: "cpc",
      utmContent: "reel-12",
      utmTerm: "lawn",
      clickId: "abc",
      landingPage: "https://example.com/book",
      formId: "11111111-1111-4111-8111-111111111111",
      publishedVersionId: "ver-1",
    });
  });

  it("keeps explicit UTM when click ids and a referrer are also present", () => {
    expect(
      parseAttributionInput({
        utm_source: "google",
        utm_medium: "cpc",
        utm_campaign: "spring",
        gclid: "gclid-1",
        fbclid: "fbclid-1",
        referrer_url: "https://www.google.com/",
      }),
    ).toMatchObject({
      utmSource: "google",
      utmMedium: "cpc",
      utmCampaign: "spring",
      clickId: "gclid-1",
      referrerUrl: "https://www.google.com/",
    });
  });

  it("coalesces click ids as gclid, then fbclid, then msclkid", () => {
    expect(parseAttributionInput({ fbclid: "fb", msclkid: "ms" }).clickId).toBe("fb");
    expect(parseAttributionInput({ msclkid: "ms" }).clickId).toBe("ms");
    expect(
      parseAttributionInput({
        gclid: "g",
        fbclid: "fb",
        msclkid: "ms",
      }).clickId,
    ).toBe("g");
  });

  it.each([
    {
      name: "explicit UTM beats gclid and a Google referrer",
      input: {
        utm_source: "instagram",
        utm_medium: "social",
        gclid: "g-1",
        referrer_url: "https://www.google.com/",
      },
      want: { utmSource: "instagram", utmMedium: "social", clickId: "g-1" },
    },
    {
      name: "gclid beats a Nextdoor referrer",
      input: { gclid: "g-1", referrer_url: "https://nextdoor.com/" },
      want: { utmSource: "google", utmMedium: "cpc", clickId: "g-1" },
    },
    {
      name: "fbclid maps to facebook/social",
      input: { fbclid: "fb-1" },
      want: { utmSource: "facebook", utmMedium: "social", clickId: "fb-1" },
    },
    {
      name: "msclkid maps to bing/cpc",
      input: { msclkid: "ms-1" },
      want: { utmSource: "bing", utmMedium: "cpc", clickId: "ms-1" },
    },
    {
      name: "ttclid maps to tiktok/social",
      input: { ttclid: "tt-1" },
      want: { utmSource: "tiktok", utmMedium: "social", clickId: "tt-1" },
    },
    {
      name: "Google referrer is organic when no click id kind is known",
      input: { referrer_url: "https://www.google.com/search?q=lawn" },
      want: { utmSource: "google", utmMedium: "organic", clickId: null },
    },
    {
      name: "google.co.uk referrer is still Google organic",
      input: { referrer_url: "https://google.co.uk/" },
      want: { utmSource: "google", utmMedium: "organic", clickId: null },
    },
    {
      name: "Facebook referrer maps to facebook/social",
      input: { referrer_url: "https://m.facebook.com/" },
      want: { utmSource: "facebook", utmMedium: "social", clickId: null },
    },
    {
      name: "Nextdoor referrer maps to nextdoor/social",
      input: { referrer_url: "https://www.nextdoor.com/" },
      want: { utmSource: "nextdoor", utmMedium: "social", clickId: null },
    },
    {
      name: "Yelp referrer maps to yelp/referral",
      input: { referrer_url: "https://www.yelp.com/biz/example" },
      want: { utmSource: "yelp", utmMedium: "referral", clickId: null },
    },
    {
      name: "generic clickId cannot recover a provider and stays unknown",
      input: { clickId: "opaque-token" },
      want: { utmSource: null, utmMedium: null, clickId: "opaque-token" },
    },
    {
      name: "generic clickId falls through to a classified referrer",
      input: { clickId: "opaque-token", referrer_url: "https://www.nextdoor.com/" },
      want: { utmSource: "nextdoor", utmMedium: "social", clickId: "opaque-token" },
    },
    {
      name: "unrecognized referrer stays Direct / unknown",
      input: { referrer_url: "https://example.com/blog" },
      want: { utmSource: null, utmMedium: null, clickId: null },
    },
    {
      name: "TikTok and Bing are not inferred from referrer hosts",
      input: { referrer_url: "https://www.tiktok.com/@shop" },
      want: { utmSource: null, utmMedium: null, clickId: null },
    },
  ])("$name", ({ input, want }) => {
    expect(parseAttributionInput(input)).toMatchObject(want);
  });
});

describe("rememberStorefrontAttribution", () => {
  it("keeps first-touch values in session storage", () => {
    const store = new Map<string, string>();
    const storage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => {
        store.set(k, v);
      },
    };

    const first = rememberStorefrontAttribution(
      parseAttributionInput({ utm_source: "first" }),
      storage,
    );
    expect(first.utmSource).toBe("first");
    expect(store.get(ATTRIBUTION_SESSION_KEY)).toContain("first");

    const second = rememberStorefrontAttribution(
      parseAttributionInput({ utm_source: "second" }),
      storage,
    );
    expect(second.utmSource).toBe("first");
    expect(hasAnyAttribution(second)).toBe(true);
  });
});

describe("captureStorefrontAttributionFromWindow", () => {
  it("reads query params and document.referrer", () => {
    const win = {
      location: { search: "?utm_source=nextdoor&utm_medium=cpc" },
      document: { referrer: "https://www.nextdoor.com/" },
    };
    expect(captureStorefrontAttributionFromWindow(win)).toEqual({
      utmSource: "nextdoor",
      utmMedium: "cpc",
      utmCampaign: null,
      referrerUrl: "https://www.nextdoor.com/",
      utmContent: null,
      utmTerm: null,
      landingPage: null,
      clickId: null,
      formId: null,
      publishedVersionId: null,
    });
  });

  it("derives google/cpc from gclid even when the referrer is Google", () => {
    const win = {
      location: { search: "?gclid=abc" },
      document: { referrer: "https://www.google.com/" },
    };
    expect(captureStorefrontAttributionFromWindow(win)).toMatchObject({
      utmSource: "google",
      utmMedium: "cpc",
      clickId: "abc",
      referrerUrl: "https://www.google.com/",
    });
  });
});
