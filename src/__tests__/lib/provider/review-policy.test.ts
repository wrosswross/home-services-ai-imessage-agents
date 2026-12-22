import { describe, expect, it } from "vitest";
import {
  externalReviewRequestMessage,
  normalizeLegacyReviewPolicy,
  resolveReviewAskDefault,
  resolveReviewDelayMinutes,
  resolveReviewDestination,
  reviewRequestCaption,
  villageReviewRequestMessage,
} from "@/lib/provider/review-policy";

describe("review-policy", () => {
  it("defaults destination to village", () => {
    expect(resolveReviewDestination({})).toBe("village");
    expect(resolveReviewDestination({ destination: "village" })).toBe("village");
    expect(resolveReviewDestination({ destination: "external" })).toBe("external");
  });

  it("builds a short Village caption with optional offering name", () => {
    expect(villageReviewRequestMessage("Auto detailing")).toBe(
      "Thanks again for having us. How was the Auto detailing?",
    );
    expect(reviewRequestCaption({ destination: "village" })).toBe(
      "Thanks again for having us. How did we do?",
    );
  });

  it("names Google on an external link", () => {
    const msg = externalReviewRequestMessage({
      serviceName: "Auto detailing",
      reviewUrl: "https://g.page/r/abc",
      businessName: "Shine Co",
    });
    expect(msg).toContain("A Google review would mean a lot.");
    expect(msg).toContain("https://g.page/r/abc");
    expect(msg).not.toContain("⭐");
  });

  it("defaults the invoice ask on and honours a stored delay including 120", () => {
    expect(resolveReviewAskDefault({})).toBe(true);
    expect(resolveReviewDelayMinutes({})).toBe(15);
    expect(resolveReviewDelayMinutes({ delayMinutes: 120 })).toBe(120);
    expect(resolveReviewDelayMinutes({ delayMinutes: 30, delayAnchor: "after_paid" })).toBe(30);
  });

  it("normalizes leftover 120 without after_paid to 15 and stamps the payment anchor", () => {
    expect(normalizeLegacyReviewPolicy({ delayMinutes: 120 })).toEqual({
      delayMinutes: 15,
      delayAnchor: "after_paid",
    });
    expect(
      normalizeLegacyReviewPolicy({ delayMinutes: 120, delayAnchor: "after_job" }),
    ).toEqual({
      delayMinutes: 15,
      delayAnchor: "after_paid",
    });
    expect(
      normalizeLegacyReviewPolicy({ delayMinutes: 120, delayAnchor: "after_paid" }),
    ).toEqual({
      delayMinutes: 120,
      delayAnchor: "after_paid",
    });
    expect(normalizeLegacyReviewPolicy({ delayMinutes: 30 })).toEqual({
      delayMinutes: 30,
      delayAnchor: "after_paid",
    });
  });
});
