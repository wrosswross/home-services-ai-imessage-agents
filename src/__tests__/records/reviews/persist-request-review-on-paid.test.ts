import { describe, expect, it } from "vitest";
import { parseRequestReviewOnPaid } from "@/records/lib/reviews/persist-request-review-on-paid";

describe("parseRequestReviewOnPaid", () => {
  it("reads an explicit boolean and ignores missing values", () => {
    expect(parseRequestReviewOnPaid({ requestReviewOnPaid: true })).toBe(true);
    expect(parseRequestReviewOnPaid({ requestReviewOnPaid: false })).toBe(false);
    expect(parseRequestReviewOnPaid({})).toBeUndefined();
    expect(parseRequestReviewOnPaid(null)).toBeUndefined();
  });
});
