import { describe, expect, it } from "vitest";

import { describeLeadSource } from "@/records/lib/leads/lead-source-label";
import { parseAttributionInput } from "@/records/lib/storefront/attribution";

const from = (raw: Parameters<typeof parseAttributionInput>[0]) =>
  describeLeadSource(parseAttributionInput(raw));

describe("describeLeadSource", () => {
  it("labels a paid Instagram campaign as an Instagram ad with its campaign", () => {
    expect(
      from({ utm_source: "instagram", utm_medium: "paid_social", utm_campaign: "spring-house-wash" }),
    ).toEqual({ kind: "ad", label: "Instagram ad", campaign: "spring-house-wash" });
  });

  it("labels a Facebook ad and Village's own Meta ads", () => {
    expect(from({ utm_source: "facebook", utm_medium: "cpc" })).toEqual({
      kind: "ad",
      label: "Facebook ad",
    });
    expect(
      from({ utm_source: "meta", utm_medium: "paid_social", utm_campaign: "quiz_magnet_q4_2026" }),
    ).toEqual({ kind: "ad", label: "Facebook or Instagram ad", campaign: "quiz_magnet_q4_2026" });
  });

  it("labels a gclid click as a Google ad", () => {
    expect(from({ gclid: "abc" })).toEqual({ kind: "ad", label: "Google ad" });
  });

  it("labels a Google referrer as Google search", () => {
    expect(from({ referrer_url: "https://www.google.com/" })).toEqual({
      kind: "search",
      label: "Google search",
    });
  });

  it("does not call fbclid alone an ad, since Meta tags organic links too", () => {
    expect(from({ fbclid: "x" })).toEqual({ kind: "social", label: "Facebook" });
  });

  it("keeps an owner's organic Instagram link as Instagram", () => {
    expect(from({ utm_source: "instagram", utm_medium: "social", utm_campaign: "bio" })).toEqual({
      kind: "social",
      label: "Instagram",
      campaign: "bio",
    });
  });

  it("labels Nextdoor, yard signs, and unknown sources readably", () => {
    expect(from({ referrer_url: "https://nextdoor.com/p/1" }).label).toBe("Nextdoor");
    expect(from({ utm_source: "yard_sign", utm_medium: "offline" })).toEqual({
      kind: "offline",
      label: "Yard sign",
    });
    expect(from({ utm_source: "door_hanger", utm_medium: "offline" })).toEqual({
      kind: "offline",
      label: "Door hanger",
    });
    expect(from({ utm_source: "church_newsletter" })).toEqual({
      kind: "other",
      label: "Church newsletter",
    });
    expect(from({ utm_source: "local_paper", utm_medium: "cpm" }).label).toBe("Local paper ad");
  });

  it("falls back to the referring site, then Direct", () => {
    expect(from({ referrer_url: "https://www.atlantamoms.com/best-of" })).toEqual({
      kind: "referral",
      label: "atlantamoms.com",
    });
    expect(from({})).toEqual({ kind: "direct", label: "Direct" });
  });

  it("caps labels at 40 characters", () => {
    expect(from({ utm_source: "x".repeat(150) }).label.length).toBeLessThanOrEqual(40);
  });
});
