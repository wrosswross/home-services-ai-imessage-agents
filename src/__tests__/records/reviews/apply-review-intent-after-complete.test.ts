import { beforeEach, describe, expect, it, vi } from "vitest";

const persistRequestReviewOnPaid = vi.fn();
const loadProviderReviewSettings = vi.fn();
const signedCommsFetch = vi.fn();

vi.mock("@/records/lib/reviews/persist-request-review-on-paid", () => ({
  persistRequestReviewOnPaid: (...args: unknown[]) => persistRequestReviewOnPaid(...args),
}));
vi.mock("@/records/lib/reviews/review-destination", () => ({
  loadProviderReviewSettings: (...args: unknown[]) => loadProviderReviewSettings(...args),
}));
vi.mock("@/records/lib/comms/server", () => ({
  signedCommsFetch: (...args: unknown[]) => signedCommsFetch(...args),
}));
vi.mock("@/records/lib/server/observability", () => ({
  captureException: vi.fn(),
}));

import {
  applyReviewIntentAfterComplete,
  invoiceIdFromEnsureResult,
} from "@/records/lib/reviews/apply-review-intent-after-complete";

const canRequestReviews = vi.hoisted(() => vi.fn(async (..._args: unknown[]) => true));
vi.mock("@/records/lib/reviews/review-plan", () => ({
  providerCanRequestReviews: (...args: unknown[]) => canRequestReviews(...args),
}));

beforeEach(() => {
  vi.clearAllMocks();
  persistRequestReviewOnPaid.mockResolvedValue(undefined);
  loadProviderReviewSettings.mockResolvedValue({ autoSendAfterJob: true, askByDefault: true });
  signedCommsFetch.mockResolvedValue({ ok: true });
});

describe("invoiceIdFromEnsureResult", () => {
  it("reads created and idempotent ids", () => {
    expect(
      invoiceIdFromEnsureResult({
        status: "created",
        invoiceId: "inv-1",
        source: "booking",
      }),
    ).toBe("inv-1");
    expect(invoiceIdFromEnsureResult({ status: "noop", reason: "none" })).toBeNull();
  });
});

describe("applyReviewIntentAfterComplete", () => {
  it("persists the checkbox on a draft invoice and does not enqueue", async () => {
    await applyReviewIntentAfterComplete({
      bookingId: "b1",
      providerProfileId: "p1",
      requestReview: false,
      invoiceResult: { status: "created", invoiceId: "inv-1", source: "booking" },
    });
    expect(persistRequestReviewOnPaid).toHaveBeenCalledWith("inv-1", false);
    expect(signedCommsFetch).not.toHaveBeenCalled();
  });

  it("enqueues a delayed review when there is no invoice and the box is checked", async () => {
    await applyReviewIntentAfterComplete({
      bookingId: "b1",
      providerProfileId: "p1",
      requestReview: true,
      invoiceResult: { status: "noop", reason: "no_billable_line_items" },
    });
    expect(persistRequestReviewOnPaid).not.toHaveBeenCalled();
    expect(signedCommsFetch).toHaveBeenCalledWith(
      "p1",
      "/api/inbox/review-request",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ bookingId: "b1" }),
      }),
    );
  });

  it("never enqueues a review on a plan without review requests", async () => {
    canRequestReviews.mockResolvedValueOnce(false);
    await applyReviewIntentAfterComplete({
      bookingId: "b1",
      providerProfileId: "p1",
      requestReview: true,
      invoiceResult: { status: "noop", reason: "no_billable_line_items" },
    });
    expect(signedCommsFetch).not.toHaveBeenCalled();
  });

  it("uses the settings default when Finish skipped the checkbox", async () => {
    loadProviderReviewSettings.mockResolvedValue({ autoSendAfterJob: false, askByDefault: false });
    await applyReviewIntentAfterComplete({
      bookingId: "b1",
      providerProfileId: "p1",
      invoiceResult: { status: "noop", reason: "no_billable_line_items" },
    });
    expect(signedCommsFetch).not.toHaveBeenCalled();
  });

  it("does not default to asking when review requests are off in Settings", async () => {
    loadProviderReviewSettings.mockResolvedValue({
      enabled: false,
      autoSendAfterJob: true,
      askByDefault: false,
    });
    await applyReviewIntentAfterComplete({
      bookingId: "b1",
      providerProfileId: "p1",
      invoiceResult: { status: "noop", reason: "no_billable_line_items" },
    });
    expect(signedCommsFetch).not.toHaveBeenCalled();
  });
});
