// @vitest-environment node

import { describe, expect, it } from "vitest";

import {
  SIGNUP_ATTRIBUTION_COOKIE,
  hasSignupAttributionParams,
  mergeSignupAttribution,
  parseSignupAttributionCookie,
  serializeSignupAttribution,
  signupAttributionFromRequest,
  signupPersonProperties,
  type SignupAttribution,
} from "@/records/lib/attribution/signup-attribution";

const NOW = new Date("2026-10-20T21:00:00.000Z");

function capture(query: string, opts: { path?: string; referrer?: string | null } = {}) {
  return signupAttributionFromRequest({
    searchParams: new URLSearchParams(query),
    pathname: opts.path ?? "/for/pressure-washing",
    referrer: opts.referrer ?? null,
    selfHost: "www.village.example.com",
    now: NOW,
  });
}

describe("signup attribution capture", () => {
  it("ignores URLs with no marketing params, so a later direct visit never wipes an ad click", () => {
    expect(hasSignupAttributionParams(new URLSearchParams("page=2"))).toBe(false);
    expect(capture("page=2")).toBeNull();
  });

  it("captures an ad landing with UTMs, the raw fbclid, and our trade/ref", () => {
    const a = capture(
      "utm_source=meta&utm_medium=paid_social&utm_campaign=quiz_magnet_q4_2026&utm_content=pw_a_feed&fbclid=AbC123&trade=pressure-washing&ref=pw_a_feed",
      { referrer: "https://l.facebook.com/" },
    );
    expect(a).toMatchObject({
      v: 1,
      trade: "pressure-washing",
      ref: "pw_a_feed",
      utmSource: "meta",
      utmMedium: "paid_social",
      utmCampaign: "quiz_magnet_q4_2026",
      utmContent: "pw_a_feed",
      fbclid: "AbC123",
      clickId: "AbC123",
      referrerUrl: "https://l.facebook.com/",
      landingPage: "/for/pressure-washing",
      capturedAt: NOW.toISOString(),
    });
  });

  it("derives a source from the click id when UTMs are missing", () => {
    expect(capture("fbclid=xyz")?.utmSource).not.toBeNull();
  });

  it("drops same-site referrers and junk slugs", () => {
    const a = capture("trade=Pressure Washing!&ref=pw_lp", {
      referrer: "https://www.village.example.com/for/pressure-washing",
    });
    expect(a?.referrerUrl).toBeNull();
    expect(a?.trade).toBeNull();
    expect(a?.ref).toBe("pw_lp");
  });
});

describe("signup attribution cookie", () => {
  it("round-trips through serialize and parse", () => {
    const a = capture("utm_source=meta&trade=junk-hauling") as SignupAttribution;
    const raw = serializeSignupAttribution(a);
    expect(raw).not.toBeNull();
    expect(parseSignupAttributionCookie(raw)).toEqual(a);
  });

  it("reads anything malformed or tampered with as no attribution", () => {
    expect(parseSignupAttributionCookie(undefined)).toBeNull();
    expect(parseSignupAttributionCookie("not-json")).toBeNull();
    expect(parseSignupAttributionCookie(encodeURIComponent(JSON.stringify({ v: 2 })))).toBeNull();
    const a = capture("utm_source=meta") as SignupAttribution;
    const bad = encodeURIComponent(JSON.stringify({ ...a, trade: "<script>" }));
    expect(parseSignupAttributionCookie(bad)).toBeNull();
  });

  it("uses a stable cookie name", () => {
    expect(SIGNUP_ATTRIBUTION_COOKIE).toBe("village-attribution");
  });
});

describe("mergeSignupAttribution", () => {
  const landing = capture("utm_source=meta&utm_content=pw_a_feed&fbclid=f1", {
    referrer: "https://l.facebook.com/",
  }) as SignupAttribution;
  const signupHop = capture(
    "magnet=quote-quiz&trade=pressure-washing&ref=pw_a_feed&utm_source=meta",
    {
      path: "/signup",
      referrer: "https://www.village.example.com/for/pressure-washing",
    },
  ) as SignupAttribution;

  it("keeps the original landing, referrer, and first-seen time on a click within our site", () => {
    const merged = mergeSignupAttribution(
      landing,
      { ...signupHop, capturedAt: "2026-10-21T00:00:00.000Z" },
      true,
    );
    expect(merged.landingPage).toBe("/for/pressure-washing");
    expect(merged.referrerUrl).toBe("https://l.facebook.com/");
    expect(merged.capturedAt).toBe(landing.capturedAt);
    expect(merged.magnet).toBe("quote-quiz");
    expect(merged.trade).toBe("pressure-washing");
    expect(merged.fbclid).toBe("f1");
  });

  it("treats a visit from anywhere else as a new touch", () => {
    expect(mergeSignupAttribution(landing, signupHop, false)).toEqual(signupHop);
    expect(mergeSignupAttribution(null, signupHop, true)).toEqual(signupHop);
  });
});

describe("signupPersonProperties", () => {
  it("carries the channel always and only the fields that are set", () => {
    const a = capture("utm_source=meta&trade=auto-detailing&ref=ad_b_story") as SignupAttribution;
    expect(signupPersonProperties("text", a, "DETAIL")).toEqual({
      signup_channel: "text",
      signup_ad_keyword: "DETAIL",
      signup_trade: "auto-detailing",
      signup_ref: "ad_b_story",
      signup_utm_source: "meta",
      signup_landing_page: "/for/pressure-washing",
    });
    expect(signupPersonProperties("web", null)).toEqual({ signup_channel: "web" });
  });
});
