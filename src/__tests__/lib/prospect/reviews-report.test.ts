import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/env", () => ({ env: { APP_URL: "https://comms.example.com" } }));
vi.mock("@/lib/prisma", () => ({ prisma: {} }));

import type { BusinessPlace } from "@/lib/prospect/google";
import { compareListings, describeReviewsReport } from "@/lib/prospect/reviews-report";

function place(id: string, rating: number, reviewCount: number, extra: Partial<BusinessPlace> = {}): BusinessPlace {
  return {
    placeId: id,
    name: id,
    address: null,
    rating,
    reviewCount,
    websiteUri: "https://example.com",
    googleMapsUri: null,
    hasHours: true,
    photoCount: 10,
    reviews: [],
    location: null,
    ...extra,
  };
}

describe("compareListings", () => {
  it("leaves out marketplaces and far-away listings", () => {
    const here = { lat: 33.77, lng: -84.29 };
    const mine = place("me", 4.6, 23, { location: here });
    const results = [
      place("LawnStarter", 4.5, 4780, { name: "LawnStarter", location: here }),
      place("savannah", 4.9, 900, { location: { lat: 32.08, lng: -81.09 } }),
      place("local", 4.7, 120, { location: { lat: 33.8, lng: -84.3 } }),
    ];
    const report = compareListings(mine, results, "lawn care near Decatur, GA");
    expect(report.top.map((p) => p.placeId)).toEqual(["local"]);
    expect(report.reviewsToMatch).toBe(97);
  });

  it("ranks them, averages the top 3 others, and lists profile gaps", () => {
    const mine = place("me", 4.6, 23, { websiteUri: null, hasHours: false, photoCount: 2 });
    const results = [place("a", 4.8, 112), place("b", 4.7, 86), place("me", 4.6, 23), place("c", 4.9, 40)];
    const report = compareListings(mine, results, "lawn care near Decatur, GA");

    expect(report.position).toBe(3);
    expect(report.top.map((p) => p.placeId)).toEqual(["a", "b", "c"]);
    expect(report.topAvgReviews).toBe(86);
    expect(report.topAvgRating).toBe(4.8);
    expect(report.reviewsToMatch).toBe(63);
    expect(report.missing).toEqual([
      "business hours",
      "a website link",
      "photos (has 2, top pros usually have 10+)",
    ]);
    expect(report.writeReviewUrl).toBe("https://search.google.com/local/writereview?placeid=me");
  });

  it("never calls a low-rated or barely-reviewed listing a top pro, even when search ranks it first", () => {
    const mine = place("me", 4.6, 23);
    const results = [place("weak", 2.6, 5), place("tiny", 5, 2), place("big", 4.6, 122), place("mid", 4.8, 88)];
    const report = compareListings(mine, results, "lawn care near Decatur, GA");
    expect(report.top.map((p) => p.placeId)).toEqual(["big", "mid"]);
    expect(report.position).toBeNull();
  });

  it("says when they are not in the search at all, and never asks for negative reviews", () => {
    const mine = place("me", 4.9, 300);
    const report = compareListings(mine, [place("a", 4.8, 112)], "lawn care near Decatur, GA");
    expect(report.position).toBeNull();
    expect(report.reviewsToMatch).toBe(0);
    expect(describeReviewsReport(report)).toContain("Not in the top 20");
  });
});
