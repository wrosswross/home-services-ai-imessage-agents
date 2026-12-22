import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  hasFeature,
  hasPlanFeature,
  hasProviderPlanFeature,
  resolveProviderPlan,
  requireFeature,
  TierForbiddenError,
  getPlanPriceCents,
  getPlanMaxSeats,
  isWithinCap,
  getCap,
  getBookingFeeBps,
  computeBookingFeeCents,
  SEAT_PRICE_CENTS,
  VINNY_OVERAGE_CENTS,
} from "@/records/lib/tier/features";

const FLAG = "NEXT_PUBLIC_BETA_MODE";

describe("resolveProviderPlan", () => {
  let original: string | undefined;

  beforeEach(() => {
    original = process.env[FLAG];
    delete process.env[FLAG];
  });

  afterEach(() => {
    if (original === undefined) delete process.env[FLAG];
    else process.env[FLAG] = original;
  });

  it("maps stored tiers to Free, Lite, and Pro", () => {
    expect(resolveProviderPlan({ tier: "FREE" })).toBe("FREE");
    expect(resolveProviderPlan({ tier: "GROWTH" })).toBe("GROWTH");
    expect(resolveProviderPlan({ tier: "SCALE" })).toBe("SCALE");
  });

  it("ignores the retired student overlay", () => {
    expect(
      resolveProviderPlan({ tier: "FREE", isStudent: true, studentStatusVerified: true }),
    ).toBe("FREE");
    expect(
      resolveProviderPlan({ tier: "GROWTH", isStudent: true, studentStatusVerified: true }),
    ).toBe("GROWTH");
  });

  it("keeps planSource=beta complimentary after enrollment closes", () => {
    expect(resolveProviderPlan({ tier: "FREE", planSource: "beta" })).toBe("BETA");
    expect(resolveProviderPlan({ tier: "GROWTH", planSource: "beta" })).toBe("BETA");
  });
});

describe("booking fee model", () => {
  it("charges 50 bps on Free and 25 bps on paid plans", () => {
    expect(getBookingFeeBps("FREE")).toBe(50);
    expect(getBookingFeeBps("GROWTH")).toBe(25);
    expect(getBookingFeeBps("SCALE")).toBe(25);
    expect(getBookingFeeBps("BETA")).toBe(0);
  });

  it("computes integer-cent fees with half-up rounding", () => {
    expect(computeBookingFeeCents("FREE", 100_00)).toBe(50);
    expect(computeBookingFeeCents("GROWTH", 100_00)).toBe(25);
    expect(computeBookingFeeCents("SCALE", 100_00)).toBe(25);
    expect(computeBookingFeeCents("BETA", 100_00)).toBe(0);
  });

  it("never charges a fee on a zero or negative total", () => {
    expect(computeBookingFeeCents("GROWTH", 0)).toBe(0);
    expect(computeBookingFeeCents("GROWTH", -500)).toBe(0);
  });
});

describe("hasFeature (enrollment closed)", () => {
  let original: string | undefined;

  beforeEach(() => {
    original = process.env[FLAG];
    delete process.env[FLAG];
  });

  afterEach(() => {
    if (original === undefined) delete process.env[FLAG];
    else process.env[FLAG] = original;
  });

  it("grants Free quotes and invoices but not crew", () => {
    expect(hasFeature("FREE", "leads")).toBe(true);
    expect(hasFeature("FREE", "quotes")).toBe(true);
    expect(hasFeature("FREE", "invoices")).toBe(true);
    expect(hasFeature("FREE", "calendar")).toBe(true);
    expect(hasFeature("FREE", "crew")).toBe(false);
    expect(hasFeature("FREE", "analytics-advanced")).toBe(false);
  });

  it("grants Lite and Pro the full ERP surface in slice A", () => {
    for (const f of [
      "quotes",
      "invoices",
      "calendar",
      "crew",
      "services",
      "analytics-advanced",
    ] as const) {
      expect(hasFeature("GROWTH", f)).toBe(true);
      expect(hasFeature("SCALE", f)).toBe(true);
    }
  });

  it("gates Lead Forms and Offers separately", () => {
    expect(hasFeature("FREE", "forms.lead-forms")).toBe(false);
    expect(hasFeature("FREE", "forms.offers")).toBe(false);
    expect(hasFeature("GROWTH", "forms.lead-forms")).toBe(true);
    expect(hasFeature("GROWTH", "forms.offers")).toBe(false);
    expect(hasFeature("SCALE", "forms.lead-forms")).toBe(true);
    expect(hasFeature("SCALE", "forms.offers")).toBe(true);
  });

  it("opens review requests and calendar invites at Lite", () => {
    for (const f of ["review-requests", "calendar-invites"] as const) {
      expect(hasFeature("FREE", f)).toBe(false);
      expect(hasFeature("GROWTH", f)).toBe(true);
      expect(hasFeature("SCALE", f)).toBe(true);
    }
  });

  it("opens autopay on Lite and Pro, not Free", () => {
    expect(hasFeature("FREE", "autopay")).toBe(false);
    expect(hasFeature("GROWTH", "autopay")).toBe(true);
    expect(hasFeature("SCALE", "autopay")).toBe(true);
    expect(hasProviderPlanFeature({ tier: "FREE" }, "autopay")).toBe(false);
    expect(hasProviderPlanFeature({ tier: "GROWTH" }, "autopay")).toBe(true);
  });

  it("keeps analytics by job, embed, and export on Pro", () => {
    for (const f of ["analytics-job", "embed-calendar", "data-export"] as const) {
      expect(hasFeature("FREE", f)).toBe(false);
      expect(hasFeature("GROWTH", f)).toBe(false);
      expect(hasFeature("SCALE", f)).toBe(true);
      expect(hasPlanFeature("BETA", f)).toBe(true);
    }
  });
});

describe("plan capabilities", () => {
  it("uses the Aug 25 catalog prices", () => {
    expect(getPlanPriceCents("FREE")).toBe(0);
    expect(getPlanPriceCents("GROWTH")).toBe(7900);
    expect(getPlanPriceCents("SCALE")).toBe(14900);
    expect(getPlanPriceCents("BETA")).toBe(0);
  });

  it("caps included seats: Free none, Lite 2, Pro 5, Beta unlimited", () => {
    expect(getPlanMaxSeats("FREE")).toBe(0);
    expect(getPlanMaxSeats("GROWTH")).toBe(2);
    expect(getPlanMaxSeats("SCALE")).toBe(5);
    expect(getPlanMaxSeats("BETA")).toBeNull();
    expect(hasPlanFeature("FREE", "crew")).toBe(false);
    expect(hasPlanFeature("GROWTH", "crew")).toBe(true);
    expect(hasPlanFeature("SCALE", "crew")).toBe(true);
  });

  it("checks features through the plan mapper when enrollment is closed", () => {
    const original = process.env[FLAG];
    delete process.env[FLAG];
    try {
      expect(hasProviderPlanFeature({ tier: "GROWTH" }, "crew")).toBe(true);
      expect(hasProviderPlanFeature({ tier: "FREE" }, "crew")).toBe(false);
      expect(hasProviderPlanFeature({ tier: "FREE", planSource: "beta" }, "crew")).toBe(true);
    } finally {
      if (original === undefined) delete process.env[FLAG];
      else process.env[FLAG] = original;
    }
  });

  it("keeps beta access equivalent to Pro for Forms and Offers", () => {
    expect(hasPlanFeature("BETA", "forms.lead-forms")).toBe(true);
    expect(hasPlanFeature("BETA", "forms.offers")).toBe(true);
  });
});

describe("usage caps", () => {
  let original: string | undefined;

  beforeEach(() => {
    original = process.env[FLAG];
    delete process.env[FLAG];
  });

  afterEach(() => {
    if (original === undefined) delete process.env[FLAG];
    else process.env[FLAG] = original;
  });

  it("caps Free at 10 quotes and 5 invoices", () => {
    expect(getCap("FREE", "estimates")).toBe(10);
    expect(getCap("FREE", "invoices")).toBe(5);
    expect(isWithinCap("FREE", "estimates", 9)).toBe(true);
    expect(isWithinCap("FREE", "estimates", 10)).toBe(false);
    expect(isWithinCap("FREE", "invoices", 5)).toBe(false);
  });

  it("does not cap Lite, Pro, or beta", () => {
    expect(getCap("GROWTH", "estimates")).toBeNull();
    expect(getCap("SCALE", "invoices")).toBeNull();
    expect(isWithinCap({ tier: "FREE", planSource: "beta" }, "estimates", 999)).toBe(true);
  });
});

describe("requireFeature server guard", () => {
  let original: string | undefined;

  beforeEach(() => {
    original = process.env[FLAG];
    delete process.env[FLAG];
  });

  afterEach(() => {
    if (original === undefined) delete process.env[FLAG];
    else process.env[FLAG] = original;
  });

  it("passes silently when the plan includes the feature", () => {
    expect(() => requireFeature({ tier: "GROWTH" }, "crew")).not.toThrow();
  });

  it("throws a 403 TierForbiddenError when below the required tier", () => {
    try {
      requireFeature({ tier: "FREE" }, "crew");
      throw new Error("expected requireFeature to throw");
    } catch (e) {
      expect(e).toBeInstanceOf(TierForbiddenError);
      const err = e as TierForbiddenError;
      expect(err.status).toBe(403);
      expect(err.messageKey).toBe("ApiErrors.tierForbidden");
      expect(err.feature).toBe("crew");
      expect(err.requiredPlans).toContain("GROWTH");
      expect(err.requiredPlans).not.toContain("FREE");
    }
  });
});

describe("pricing constants", () => {
  it("defines per-seat at $5/mo and Vinny overage at $0.50", () => {
    expect(SEAT_PRICE_CENTS).toBe(500);
    expect(VINNY_OVERAGE_CENTS).toBe(50);
  });
});
