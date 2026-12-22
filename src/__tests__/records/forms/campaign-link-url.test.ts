import { describe, expect, it } from "vitest";
import {
  attributionToRequestPayload,
  captureStorefrontAttributionFromWindow,
  copyAttributionSearchParams,
  resolveFirstAndLatestAttribution,
} from "@/records/lib/storefront/attribution";
import {
  buildCampaignFormUrl,
  buildCampaignStorefrontUrl,
  serializeFormCampaignLink,
  slugifyCampaignToken,
} from "@/records/lib/storefront/campaign-link";
import { PUBLIC_STOREFRONT_HOST } from "@/records/lib/share-link";
import { captureHostedPath } from "@/records/lib/forms/capture-snapshot";

const FORM_ID = "11111111-1111-4111-8111-111111111111";
const LINK = {
  utmSource: "google",
  utmMedium: "cpc",
  utmCampaign: "spring_pressure_wash",
};

function memoryStore() {
  const store = new Map<string, string>();
  return {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => {
      store.set(key, value);
    },
  };
}

describe("buildCampaignFormUrl", () => {
  it("derives the hosted /f/[formId] URL with UTM params and does not need a stored URL", () => {
    const url = new URL(buildCampaignFormUrl({ id: FORM_ID }, LINK));
    expect(url.origin).toBe(PUBLIC_STOREFRONT_HOST);
    expect(url.pathname).toBe(captureHostedPath(FORM_ID));
    expect(url.searchParams.get("utm_source")).toBe("google");
    expect(url.searchParams.get("utm_medium")).toBe("cpc");
    expect(url.searchParams.get("utm_campaign")).toBe("spring_pressure_wash");
  });

  it("stamps the same UTM params onto an embed host page, preserving existing query", () => {
    const url = new URL(
      buildCampaignFormUrl(
        { id: FORM_ID, hostPageUrl: "https://averyshomeservices.example.com/contact?ref=nav" },
        LINK,
      ),
    );
    expect(url.origin).toBe("https://averyshomeservices.example.com");
    expect(url.pathname).toBe("/contact");
    expect(url.searchParams.get("ref")).toBe("nav");
    expect(url.searchParams.get("utm_source")).toBe("google");
    expect(url.searchParams.get("utm_medium")).toBe("cpc");
    expect(url.searchParams.get("utm_campaign")).toBe("spring_pressure_wash");
  });

  it("falls back to the hosted form when hostPageUrl is not an absolute URL", () => {
    const url = new URL(
      buildCampaignFormUrl({ id: FORM_ID, hostPageUrl: "averyshomeservices.example.com/contact" }, LINK),
    );
    expect(url.pathname).toBe(captureHostedPath(FORM_ID));
    expect(url.searchParams.get("utm_campaign")).toBe("spring_pressure_wash");
  });

  it("reuses slugifyCampaignToken unchanged", () => {
    expect(slugifyCampaignToken("Spring lawn")).toBe("spring_lawn");
  });
});

describe("campaign URL attribution round-trip", () => {
  it("carries utm_campaign from a hosted campaign URL into firstTouch for form capture", () => {
    const generated = buildCampaignFormUrl({ id: FORM_ID }, LINK);
    const parsed = new URL(generated);
    const captured = captureStorefrontAttributionFromWindow({
      location: { search: parsed.search, href: generated },
      document: { referrer: "" },
    });
    const { firstTouch } = resolveFirstAndLatestAttribution(
      { ...captured, formId: FORM_ID },
      memoryStore(),
    );
    const submitBody = attributionToRequestPayload({ ...firstTouch, formId: FORM_ID });
    expect(firstTouch.utmSource).toBe("google");
    expect(firstTouch.utmMedium).toBe("cpc");
    expect(firstTouch.utmCampaign).toBe("spring_pressure_wash");
    expect(submitBody.utmCampaign).toBe("spring_pressure_wash");
  });

  it("carries utm_campaign from an embed-host campaign URL into iframe capture firstTouch", () => {
    const generated = buildCampaignFormUrl(
      { id: FORM_ID, hostPageUrl: "https://averyshomeservices.example.com/" },
      LINK,
    );
    const iframeUrl = new URL(`${PUBLIC_STOREFRONT_HOST}${captureHostedPath(FORM_ID)}`);
    copyAttributionSearchParams(new URL(generated).search, iframeUrl.searchParams);
    const captured = captureStorefrontAttributionFromWindow({
      location: { search: iframeUrl.search, href: iframeUrl.toString() },
      document: { referrer: generated },
    });
    const { firstTouch } = resolveFirstAndLatestAttribution(
      { ...captured, formId: FORM_ID },
      memoryStore(),
    );
    expect(firstTouch.utmCampaign).toBe("spring_pressure_wash");
    expect(attributionToRequestPayload({ ...firstTouch, formId: FORM_ID }).utmCampaign).toBe(
      "spring_pressure_wash",
    );
  });
});

describe("serializeFormCampaignLink", () => {
  it("returns a live hosted URL instead of a stored one", () => {
    const dto = serializeFormCampaignLink(
      { id: FORM_ID },
      {
        id: "55555555-5555-4555-8555-555555555555",
        name: "Spring pressure wash",
        utmSource: LINK.utmSource,
        utmMedium: LINK.utmMedium,
        utmCampaign: LINK.utmCampaign,
        createdAt: new Date("2026-09-14T00:00:00.000Z"),
      },
    );
    expect(dto.url).toBe(buildCampaignFormUrl({ id: FORM_ID }, LINK));
    expect(dto.createdAt).toBe("2026-09-14T00:00:00.000Z");
  });
});

describe("buildCampaignStorefrontUrl", () => {
  it("still derives storefront URLs from slug plus UTM fields", () => {
    const url = new URL(buildCampaignStorefrontUrl("collegeboys", LINK));
    expect(url.pathname).toBe("/s/collegeboys");
    expect(url.searchParams.get("utm_campaign")).toBe("spring_pressure_wash");
  });
});
