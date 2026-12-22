import { afterEach, beforeEach, describe, it, expect } from "vitest";
import { hasProviderPlanFeature } from "@/records/lib/tier/features";

const FLAG = "NEXT_PUBLIC_BETA_MODE";

describe("analytics-advanced tier gate", () => {
  let original: string | undefined;

  beforeEach(() => {
    original = process.env[FLAG];
    delete process.env[FLAG];
  });

  afterEach(() => {
    if (original === undefined) delete process.env[FLAG];
    else process.env[FLAG] = original;
  });

  it("Free is denied", () => {
    expect(hasProviderPlanFeature({ tier: "FREE" }, "analytics-advanced")).toBe(false);
  });

  it("Lite is allowed", () => {
    expect(hasProviderPlanFeature({ tier: "GROWTH" }, "analytics-advanced")).toBe(true);
  });

  it("Pro is allowed", () => {
    expect(hasProviderPlanFeature({ tier: "SCALE" }, "analytics-advanced")).toBe(true);
  });

  it("beta planSource stays allowed after enrollment closes", () => {
    expect(
      hasProviderPlanFeature({ tier: "FREE", planSource: "beta" }, "analytics-advanced"),
    ).toBe(true);
  });
});
