import { describe, expect, it } from "vitest";
import {
  DEFAULT_REVIEW_DELAY_MINUTES,
  externalReviewRequestMessage,
  isReviewRequestsEnabled,
  resolveProviderReviewSettings,
  resolveReviewAskDefault,
  resolveReviewDelayMinutes,
} from "@/records/lib/reviews/review-destination";

describe("externalReviewRequestMessage", () => {
  it("names Google when the URL is a Google host", () => {
    const msg = externalReviewRequestMessage({
      serviceName: "Auto detailing",
      reviewUrl: "https://g.page/r/abc",
      businessName: "Detail Pros",
    });
    expect(msg).toContain("A Google review would mean a lot.");
    expect(msg).toContain("https://g.page/r/abc");
    expect(msg).not.toContain("Auto detailing");
  });

  it("uses generic copy for an unknown host", () => {
    const msg = externalReviewRequestMessage({
      serviceName: null,
      reviewUrl: "https://reviews.example/x",
      businessName: "Detail Pros",
    });
    expect(msg).toContain("we would love a review");
    expect(msg).toContain("https://reviews.example/x");
  });
});

describe("review settings defaults", () => {
  it("defaults delay to 15 minutes after paid", () => {
    expect(DEFAULT_REVIEW_DELAY_MINUTES).toBe(15);
    expect(resolveReviewDelayMinutes({})).toBe(15);
  });

  it("honours a stored delay as written, including 120, with or without an anchor", () => {
    expect(resolveReviewDelayMinutes({ delayMinutes: 120 })).toBe(120);
    expect(resolveReviewDelayMinutes({ delayMinutes: 120, delayAnchor: "after_paid" })).toBe(120);
    expect(resolveReviewDelayMinutes({ delayMinutes: 30 })).toBe(30);
  });

  it("defaults the invoice checkbox on unless explicitly off", () => {
    expect(resolveReviewAskDefault({})).toBe(true);
    expect(resolveReviewAskDefault({ autoSendAfterJob: false })).toBe(false);
  });
});

describe("one review-requests setting (matches the messaging side)", () => {
  it("defaults on when nothing is stored", () => {
    expect(isReviewRequestsEnabled({})).toBe(true);
    expect(isReviewRequestsEnabled(null)).toBe(true);
    expect(resolveProviderReviewSettings({})).toMatchObject({
      enabled: true,
      autoSendAfterJob: true,
      askByDefault: true,
      destination: "village",
      reviewUrl: null,
      delayMinutes: 15,
    });
  });

  it("is off when either stored key is false", () => {
    expect(isReviewRequestsEnabled({ customerCommunication: { reviewRequests: false } })).toBe(
      false,
    );
    expect(isReviewRequestsEnabled({ reviews: { enabled: false } })).toBe(false);
    expect(
      isReviewRequestsEnabled({
        customerCommunication: { reviewRequests: true },
        reviews: { enabled: true },
      }),
    ).toBe(true);
  });

  it("only asks by default when the setting is on and the provider asks by default", () => {
    expect(
      resolveProviderReviewSettings({ customerCommunication: { reviewRequests: false } })
        .askByDefault,
    ).toBe(false);
    expect(
      resolveProviderReviewSettings({ reviews: { autoSendAfterJob: false } }).askByDefault,
    ).toBe(false);
  });
});
