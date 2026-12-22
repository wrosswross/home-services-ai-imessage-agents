import { beforeEach, describe, expect, it, vi } from "vitest";

const mockQueryRaw = vi.hoisted(() => vi.fn());

vi.mock("@/lib/prisma", () => ({ prisma: { $queryRaw: mockQueryRaw } }));

import { loadProviderPlan, planHasUnlimitedAgentReplies } from "@/lib/provider/provider-plan";

beforeEach(() => {
  vi.clearAllMocks();
});

describe("planHasUnlimitedAgentReplies", () => {
  it.each([
    [{ tier: "FREE", planSource: null }, false],
    [{ tier: "FREE", planSource: "stripe" }, false],
    [{ tier: "FREE", planSource: "beta" }, true],
    [{ tier: "GROWTH", planSource: null }, true],
    [{ tier: "SCALE", planSource: null }, true],
    [{ tier: "GROWTH", planSource: "beta" }, true],
    [{ tier: null, planSource: null }, false],
    [{ tier: "STARTER", planSource: null }, false],
  ])("%o -> unlimited %s", (plan, expected) => {
    expect(planHasUnlimitedAgentReplies(plan)).toBe(expected);
  });
});

describe("loadProviderPlan", () => {
  it("reads tier and plan_source from the provider profile", async () => {
    mockQueryRaw.mockResolvedValue([{ tier: "GROWTH", plan_source: "stripe" }]);
    await expect(loadProviderPlan("t1")).resolves.toEqual({ tier: "GROWTH", planSource: "stripe" });
  });

  it("reads a missing profile as the FREE default", async () => {
    mockQueryRaw.mockResolvedValue([]);
    await expect(loadProviderPlan("t1")).resolves.toEqual({ tier: "FREE", planSource: null });
  });
});
