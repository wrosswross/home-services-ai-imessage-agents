import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/records/lib/tier/beta", () => ({
  isBetaMode: () => false,
  isBetaPlanSource: (v: string | null) => v === "beta",
}));

const state = vi.hoisted(() => ({
  used: 0,
  tier: "FREE",
  planSource: null as string | null,
  runs: new Map<string, string>(),
}));
const tx = {
  providerProfile: {
    findUniqueOrThrow: async () => ({ tier: state.tier, planSource: state.planSource }),
    update: async () => {
      state.used += 1;
      return { vinnyUsedThisMonth: state.used };
    },
  },
  vinnyTaskEvent: {
    createMany: async ({ data }: { data: Array<{ runId: string; billing: string }> }) => {
      const row = data[0]!;
      if (state.runs.has(row.runId)) return { count: 0 };
      state.runs.set(row.runId, row.billing);
      return { count: 1 };
    },
  },
};
vi.mock("@/records/lib/prisma", () => ({
  prisma: { $transaction: async (fn: (t: typeof tx) => unknown) => fn(tx) },
}));
vi.mock("@/records/lib/usage-cycle", () => ({
  ensureUsageCycleCurrentFor: async () => ({ vinnyUsedThisMonth: state.used }),
}));

import { recordVinnyTask } from "@/records/lib/billing/record-vinny-task";

const P = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";

beforeEach(() => {
  state.used = 0;
  state.tier = "FREE";
  state.planSource = null;
  state.runs.clear();
});

describe("recordVinnyTask", () => {
  it("counts a run once, however many times comms retries it", async () => {
    expect(await recordVinnyTask({ runId: "sms:1", providerProfileId: P, source: "sms" })).toEqual({
      counted: true,
      used: 1,
      included: 10,
    });
    expect(await recordVinnyTask({ runId: "sms:1", providerProfileId: P, source: "sms" })).toEqual({
      counted: false,
      used: 1,
      included: 10,
    });
  });

  it("marks tasks past the included ones as uncharged, never blocked", async () => {
    state.used = 10;
    const out = await recordVinnyTask({ runId: "sms:11", providerProfileId: P, source: "sms" });
    expect(out.counted).toBe(true);
    expect(state.runs.get("sms:11")).toBe("uncharged");
  });

  it("has no included limit for beta accounts", async () => {
    state.planSource = "beta";
    state.used = 400;
    expect(
      (await recordVinnyTask({ runId: "a", providerProfileId: P, source: "app_chat" })).included,
    ).toBeNull();
    expect(state.runs.get("a")).toBe("included");
  });
});
