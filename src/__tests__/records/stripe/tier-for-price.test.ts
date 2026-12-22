import { afterEach, describe, expect, it, vi } from "vitest";

import { getTierForPriceId, resolveTierFromSubscription } from "@/records/lib/stripe/tiers";

describe("Stripe price to plan", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("maps the current prices from env", () => {
    vi.stubEnv("STRIPE_PRICE_ID_GROWTH", "price_new_lite");
    vi.stubEnv("STRIPE_PRICE_ID_SCALE", "price_new_pro");
    expect(getTierForPriceId("price_new_lite")).toBe("GROWTH");
    expect(getTierForPriceId("price_new_pro")).toBe("SCALE");
  });

  it("keeps subscribers on the pre-December prices on their plan", () => {
    vi.stubEnv("STRIPE_PRICE_ID_GROWTH", "price_new_lite");
    vi.stubEnv("STRIPE_PRICE_ID_SCALE", "price_new_pro");
    expect(getTierForPriceId("price_example_lite_monthly")).toBe("GROWTH");
    expect(getTierForPriceId("price_example_pro_monthly")).toBe("SCALE");
    expect(getTierForPriceId("price_unknown")).toBeNull();
  });

  it("an old Pro subscription with no plan tag stays Pro", () => {
    vi.stubEnv("STRIPE_PRICE_ID_SCALE", "price_new_pro");
    const sub = {
      metadata: {},
      status: "active",
      items: { data: [{ price: { id: "price_example_pro_monthly" } }] },
    } as unknown as Parameters<typeof resolveTierFromSubscription>[0];
    expect(resolveTierFromSubscription(sub)).toBe("SCALE");
  });
});
