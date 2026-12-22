import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  getPlanPriceCents,
  getBookingFeeBps,
  hasFeature,
  hasProviderPlanFeature,
  resolveProviderPlan,
  requireFeature,
  type Feature,
} from "@/records/lib/tier/features";
import { betaEnrollmentCreateData, hasComplimentaryPro } from "@/records/lib/tier/beta";

// Every gated feature in the product. Beta must unlock all of them.
const ALL_FEATURES: Feature[] = [
  "leads",
  "quotes",
  "invoices",
  "calendar",
  "crew",
  "pnl",
  "cofounders",
  "storefront",
  "messages",
  "expenses",
  "ledger",
  "services",
  "analytics-advanced",
];

const FLAG = "NEXT_PUBLIC_BETA_MODE";

describe("beta mode", () => {
  // isBetaMode() reads process.env at call time, so toggling the env var
  // between tests fully simulates flipping the flag on and off.
  let original: string | undefined;

  beforeEach(() => {
    original = process.env[FLAG];
  });

  afterEach(() => {
    if (original === undefined) delete process.env[FLAG];
    else process.env[FLAG] = original;
  });

  describe("when beta mode is ON", () => {
    beforeEach(() => {
      process.env[FLAG] = "true";
    });

    it("resolves every stored tier to the free BETA plan", () => {
      expect(resolveProviderPlan({ tier: "FREE" })).toBe("BETA");
      expect(resolveProviderPlan({ tier: "GROWTH" })).toBe("BETA");
      expect(resolveProviderPlan({ tier: "SCALE" })).toBe("BETA");
      expect(
        resolveProviderPlan({ tier: "FREE", isStudent: true, studentStatusVerified: true }),
      ).toBe("BETA");
    });

    it("grants every feature to every provider", () => {
      for (const f of ALL_FEATURES) {
        expect(hasProviderPlanFeature({ tier: "FREE" }, f)).toBe(true);
        expect(hasFeature("FREE", f)).toBe(true);
      }
    });

    it("never throws from the server feature guard", () => {
      expect(() => requireFeature({ tier: "FREE" }, "crew")).not.toThrow();
      expect(() => requireFeature({ tier: "FREE" }, "invoices")).not.toThrow();
    });

    it("is free and takes no platform booking fee", () => {
      expect(getPlanPriceCents("BETA")).toBe(0);
      expect(getBookingFeeBps("BETA")).toBe(0);
    });

    it("writes planSource=beta on new profiles while enrollment is open", () => {
      const data = betaEnrollmentCreateData();
      expect(data).toEqual(
        expect.objectContaining({ planSource: "beta", grandfatheredAt: expect.any(Date) }),
      );
    });
  });

  describe("when beta mode is OFF", () => {
    beforeEach(() => {
      delete process.env[FLAG];
    });

    it("restores the normal tier resolution", () => {
      expect(resolveProviderPlan({ tier: "FREE" })).toBe("FREE");
      expect(resolveProviderPlan({ tier: "GROWTH" })).toBe("GROWTH");
      expect(resolveProviderPlan({ tier: "SCALE" })).toBe("SCALE");
    });

    it("re-gates crew behind a paid plan. Free still has capped quotes and invoices", () => {
      expect(hasFeature("FREE", "crew")).toBe(false);
      expect(hasFeature("FREE", "invoices")).toBe(true);
      expect(() => requireFeature({ tier: "FREE" }, "crew")).toThrow();
    });

    it("keeps existing planSource=beta complimentary after enrollment closes", () => {
      expect(resolveProviderPlan({ tier: "FREE", planSource: "beta" })).toBe("BETA");
      expect(hasProviderPlanFeature({ tier: "FREE", planSource: "beta" }, "crew")).toBe(true);
    });

    it("does not stamp new profiles as beta after enrollment closes", () => {
      expect(betaEnrollmentCreateData()).toEqual({});
    });
  });

  describe("hasComplimentaryPro", () => {
    it("covers everyone while enrollment is open", () => {
      process.env[FLAG] = "true";
      expect(hasComplimentaryPro(null)).toBe(true);
    });

    it("keeps beta accounts on Pro after enrollment closes, and only them", () => {
      process.env[FLAG] = "false";
      expect(hasComplimentaryPro("beta")).toBe(true);
      expect(hasComplimentaryPro("stripe")).toBe(false);
      expect(hasComplimentaryPro(null)).toBe(false);
    });
  });
});
