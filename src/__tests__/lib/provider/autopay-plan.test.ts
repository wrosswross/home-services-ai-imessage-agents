import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  env: {
    AUTOPAY_ENABLED: undefined as string | undefined,
    AUTOPAY_PROVIDER_PROFILE_IDS: undefined as string | undefined,
  },
  queryRaw: vi.fn(),
}));
vi.mock("@/lib/env", () => ({ env: m.env }));
vi.mock("@/lib/prisma", () => ({ prisma: { $queryRaw: m.queryRaw } }));

import {
  planIncludesAutopay,
  providerHasAutopay,
} from "@/lib/provider/autopay-plan";

describe("autopay gate", () => {
  beforeEach(() => m.queryRaw.mockReset());
  afterEach(() => {
    m.env.AUTOPAY_ENABLED = undefined;
    m.env.AUTOPAY_PROVIDER_PROFILE_IDS = undefined;
  });

  it("is Lite, Pro and beta only", () => {
    expect(planIncludesAutopay({ tier: "GROWTH", planSource: "stripe" })).toBe(
      true,
    );
    expect(planIncludesAutopay({ tier: "SCALE", planSource: "apple" })).toBe(
      true,
    );
    expect(planIncludesAutopay({ tier: "FREE", planSource: "beta" })).toBe(
      true,
    );
    expect(planIncludesAutopay({ tier: "FREE", planSource: null })).toBe(false);
  });

  it("is off for everyone, Pro included, until the rollout flag is on", async () => {
    m.queryRaw.mockResolvedValue([{ tier: "SCALE", plan_source: "stripe" }]);
    expect(await providerHasAutopay("t1")).toBe(false);
    expect(m.queryRaw).not.toHaveBeenCalled();
    m.env.AUTOPAY_ENABLED = "true";
    expect(await providerHasAutopay("t1")).toBe(true);
    m.queryRaw.mockResolvedValue([{ tier: "FREE", plan_source: null }]);
    expect(await providerHasAutopay("t1")).toBe(false);
  });

  describe("pilot list (AUTOPAY_PROVIDER_PROFILE_IDS)", () => {
    const PILOT = "22222222-2222-4222-8222-222222222222";
    const OTHER = "33333333-3333-4333-8333-333333333333";

    it("an empty or blank list changes nothing: off for everyone, no query", async () => {
      m.queryRaw.mockResolvedValue([{ tier: "SCALE", plan_source: "stripe" }]);
      for (const value of [undefined, "", " , "]) {
        m.env.AUTOPAY_PROVIDER_PROFILE_IDS = value;
        expect(await providerHasAutopay(PILOT)).toBe(false);
      }
      expect(m.queryRaw).not.toHaveBeenCalled();
    });

    it("is on for a listed Lite or Pro tenant only, with the flag off", async () => {
      m.env.AUTOPAY_PROVIDER_PROFILE_IDS = ` ${OTHER}, ${PILOT.toUpperCase()} `;
      m.queryRaw.mockResolvedValue([{ tier: "SCALE", plan_source: "stripe" }]);
      expect(await providerHasAutopay(PILOT)).toBe(true);
      m.queryRaw.mockResolvedValue([{ tier: "FREE", plan_source: null }]);
      expect(await providerHasAutopay(PILOT)).toBe(false);

      m.queryRaw.mockReset();
      m.queryRaw.mockResolvedValue([{ tier: "SCALE", plan_source: "stripe" }]);
      m.env.AUTOPAY_PROVIDER_PROFILE_IDS = OTHER;
      expect(await providerHasAutopay(PILOT)).toBe(false);
      expect(m.queryRaw).not.toHaveBeenCalled();
    });
  });
});
