import { describe, expect, it } from "vitest";
import {
  instagramProfileUrlFromProofs,
  mergeSocialProofsForDisplay,
  type PublicSocialProof,
} from "@/records/lib/storefront/public-data";

const baseProofs: PublicSocialProof[] = [
  {
    platform: "instagram",
    profileUrl: "https://instagram.com/maestro",
    ratingValue: null,
    ratingLabel: null,
    embedHtml: "<blockquote>ig</blockquote>",
  },
  {
    platform: "yelp",
    profileUrl: "https://yelp.com/biz/maestro",
    ratingValue: 4.5,
    ratingLabel: "12 reviews",
    embedHtml: null,
  },
];

describe("mergeSocialProofsForDisplay", () => {
  it("appends a Google chip when rating data is present", () => {
    const merged = mergeSocialProofsForDisplay(baseProofs, {
      googleRatingAvg: 4.8,
      googleRatingCount: 22,
      hasInstagramFeed: false,
    });

    expect(merged).toHaveLength(3);
    expect(merged[2]).toEqual({
      platform: "google",
      profileUrl: null,
      ratingValue: 4.8,
      ratingLabel: "22 reviews",
      embedHtml: null,
    });
    expect(merged[0]?.embedHtml).toBe("<blockquote>ig</blockquote>");
  });

  it("clears Instagram embed HTML when a native feed is shown", () => {
    const merged = mergeSocialProofsForDisplay(baseProofs, {
      googleRatingAvg: null,
      googleRatingCount: null,
      hasInstagramFeed: true,
    });

    expect(merged).toHaveLength(2);
    expect(merged[0]?.embedHtml).toBeNull();
    expect(merged[1]?.platform).toBe("yelp");
  });

  it("skips Google chip when count is missing", () => {
    const merged = mergeSocialProofsForDisplay([], {
      googleRatingAvg: 5,
      googleRatingCount: null,
      hasInstagramFeed: false,
    });
    expect(merged).toEqual([]);
  });
});

describe("instagramProfileUrlFromProofs", () => {
  it("returns the Instagram profile URL when present", () => {
    expect(instagramProfileUrlFromProofs(baseProofs)).toBe("https://instagram.com/maestro");
  });

  it("returns null when no Instagram proof exists", () => {
    expect(instagramProfileUrlFromProofs([baseProofs[1]!])).toBeNull();
  });
});
