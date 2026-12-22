import { describe, expect, it, vi } from "vitest";
import type { Prisma } from "@prisma/client";

const mockQueryRaw = vi.hoisted(() => vi.fn());
vi.mock("@/lib/prisma", () => ({ prisma: { $queryRaw: mockQueryRaw } }));

import {
  planIncludesReviewRequests,
  providerCanRequestReviews,
} from "@/lib/provider/review-plan";

describe("review requests plan gate (matches Village providerCanRequestReviews)", () => {
  it.each([
    [{ tier: "FREE", planSource: null }, false],
    [{ tier: "FREE", planSource: "apple" }, false],
    [{ tier: "FREE", planSource: "stripe" }, false],
    [{ tier: "FREE", planSource: "beta" }, true],
    [{ tier: "GROWTH", planSource: null }, true],
    [{ tier: "SCALE", planSource: "stripe" }, true],
    [{ tier: null, planSource: null }, false],
  ])("%j -> %s", (plan, allowed) => {
    expect(planIncludesReviewRequests(plan)).toBe(allowed);
  });

  it("reads this tenant's profile only, and fails closed when missing", async () => {
    mockQueryRaw.mockResolvedValueOnce([]);
    expect(await providerCanRequestReviews("t1")).toBe(false);
    const sql = mockQueryRaw.mock.calls[0]![0] as Prisma.Sql;
    expect(sql.values).toEqual(["t1"]);
    mockQueryRaw.mockResolvedValueOnce([{ tier: "GROWTH", plan_source: null }]);
    expect(await providerCanRequestReviews("t1")).toBe(true);
  });
});
