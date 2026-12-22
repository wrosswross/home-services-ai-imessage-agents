import { describe, expect, it } from "vitest";

import { withFullLoopReviewsEnabled } from "@/eval/full-loop-prefs";
import { buildProviderToolPrefs } from "@/lib/settings/tool-policy";

describe("withFullLoopReviewsEnabled", () => {
  it("opts reviews on without dropping other channel policy", () => {
    const next = withFullLoopReviewsEnabled({
      email: { outboundEnabled: true },
      customerCommunication: { receiptDelivery: true },
    });
    expect(next.email).toEqual({ outboundEnabled: true });
    expect(next.reviews).toEqual({ enabled: true, destination: "village" });
    expect(next.customerCommunication).toEqual({
      receiptDelivery: true,
      reviewRequests: true,
    });
    expect(
      buildProviderToolPrefs({}, next, { reviewRequests: true }).disabledToolNames.has(
        "send_review_request",
      ),
    ).toBe(false);
  });
});
