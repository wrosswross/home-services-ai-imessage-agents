import { describe, expect, it } from "vitest";
import { formatReviewAttribution } from "@/records/lib/storefront/review-attribution";

describe("formatReviewAttribution", () => {
  it("formats a full name to First L.", () => {
    expect(formatReviewAttribution("Sarah Mitchell")).toBe("Sarah M.");
  });

  it("uses only the last token's initial when there are middle names", () => {
    expect(formatReviewAttribution("Mary Jane Watson")).toBe("Mary W.");
  });

  it("is idempotent on already-formatted input", () => {
    expect(formatReviewAttribution("Sarah M.")).toBe("Sarah M.");
  });

  it("uppercases the last initial", () => {
    expect(formatReviewAttribution("james tiberius kirk")).toBe("james K.");
  });

  it("collapses extra whitespace", () => {
    expect(formatReviewAttribution("  John   Doe  ")).toBe("John D.");
  });

  it("returns the single token unchanged when there is no last name", () => {
    expect(formatReviewAttribution("Beyonce")).toBe("Beyonce");
  });

  it("falls back to Anonymous for empty input", () => {
    expect(formatReviewAttribution("   ")).toBe("Anonymous");
  });
});
