import { describe, it, expect, vi, beforeEach } from "vitest";

import { getUsagePeriod } from "@/lib/settings/usage-period";

const mockProviderPreferencesFindUnique = vi.hoisted(() => vi.fn());
const mockUsageLedgerAggregate = vi.hoisted(() => vi.fn());
const mockUsageLedgerGroupBy = vi.hoisted(() => vi.fn());
const mockMessageFindMany = vi.hoisted(() => vi.fn());
const mockTransportLedgerAggregate = vi.hoisted(() => vi.fn());
const mockLoadProviderPlan = vi.hoisted(() => vi.fn());

vi.mock("@/lib/prisma", () => ({
  prisma: {
    providerPreferences: { findUnique: mockProviderPreferencesFindUnique },
    usageLedger: {
      aggregate: mockUsageLedgerAggregate,
      groupBy: mockUsageLedgerGroupBy,
    },
    message: { findMany: mockMessageFindMany },
    transportLedger: { aggregate: mockTransportLedgerAggregate },
  },
}));

vi.mock("@/lib/provider/provider-plan", () => ({
  loadProviderPlan: mockLoadProviderPlan,
}));

const TENANT_A = "11111111-1111-4111-8111-111111111111";

function setupEmptyMocks() {
  mockProviderPreferencesFindUnique.mockResolvedValue({
    monthlyTokenAllowance: BigInt(0),
  });
  mockLoadProviderPlan.mockResolvedValue({ tier: "FREE", planSource: null });
  mockUsageLedgerAggregate.mockResolvedValue({
    _count: { id: 0 },
    _sum: {
      inputTokens: BigInt(0),
      outputTokens: BigInt(0),
      cachedInputTokens: BigInt(0),
      costMicroDollars: BigInt(0),
    },
  });
  mockUsageLedgerGroupBy.mockResolvedValue([]);
  mockMessageFindMany.mockResolvedValue([]);
  mockTransportLedgerAggregate.mockResolvedValue({
    _count: { id: 0 },
    _sum: { costMicros: BigInt(0) },
  });
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("getUsagePeriod", () => {
  it("returns UTC calendar month boundaries", () => {
    const { start, end } = getUsagePeriod(new Date("2026-06-15T12:00:00Z"));
    expect(start.toISOString()).toBe("2026-06-01T00:00:00.000Z");
    expect(end.toISOString()).toBe("2026-07-01T00:00:00.000Z");
  });
});

describe("loadUsageStats", () => {
  it("returns tenant-scoped aggregates with tool counts", async () => {
    setupEmptyMocks();
    mockProviderPreferencesFindUnique.mockResolvedValue({
      monthlyTokenAllowance: BigInt(1_000_000),
    });
    mockLoadProviderPlan.mockResolvedValue({ tier: "GROWTH", planSource: "stripe" });
    mockUsageLedgerAggregate.mockResolvedValue({
      _count: { id: 3 },
      _sum: {
        inputTokens: BigInt(500),
        outputTokens: BigInt(200),
        cachedInputTokens: BigInt(100),
        costMicroDollars: BigInt(250_000),
      },
    });
    mockUsageLedgerGroupBy.mockImplementation(async (args: { by: string[] }) => {
      if (args.by.includes("channel")) {
        return [
          {
            channel: "sms",
            _count: { id: 2 },
            _sum: {
              inputTokens: BigInt(400),
              outputTokens: BigInt(150),
              cachedInputTokens: BigInt(80),
              costMicroDollars: BigInt(200_000),
            },
          },
          {
            channel: "email",
            _count: { id: 1 },
            _sum: {
              inputTokens: BigInt(100),
              outputTokens: BigInt(50),
              cachedInputTokens: BigInt(20),
              costMicroDollars: BigInt(50_000),
            },
          },
        ];
      }
      return [
        {
          purpose: "main_agent",
          _count: { id: 2 },
          _sum: { costMicroDollars: BigInt(200_000) },
        },
        {
          purpose: "classifier",
          _count: { id: 1 },
          _sum: { costMicroDollars: BigInt(50_000) },
        },
      ];
    });
    mockMessageFindMany.mockResolvedValue([
      {
        toolCalls: [
          { id: "t1", name: "create_quote", input: {}, result: "ok" },
          { id: "t2", name: "create_quote", input: {}, result: "ok" },
          { id: "t3", name: "relay_to_customer", input: {}, result: "ok" },
        ],
      },
    ]);
    mockTransportLedgerAggregate.mockImplementation(
      async (args: { where?: { channel?: string } }) => {
        if (args.where?.channel === "sms") {
          return {
            _count: { id: 4 },
            _sum: { costMicros: BigInt(40_000) },
          };
        }
        if (args.where?.channel === "email") {
          return {
            _count: { id: 2 },
            _sum: { costMicros: BigInt(60_000) },
          };
        }
        return {
          _count: { id: 0 },
          _sum: { costMicros: BigInt(0) },
        };
      },
    );

    const { loadUsageStats } = await import("@/lib/settings/usage-stats");
    const stats = await loadUsageStats(
      TENANT_A,
      new Date("2026-06-15T00:00:00Z"),
    );

    expect(mockUsageLedgerAggregate).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ tenantId: TENANT_A }),
      }),
    );
    expect(mockMessageFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          conversation: { tenantId: TENANT_A },
        }),
      }),
    );

    expect(mockLoadProviderPlan).toHaveBeenCalledWith(TENANT_A);
    expect(stats.plan.tier).toBe("growth");
    expect(stats.plan.monthlyTokenAllowance).toBe(1_000_000);
    expect(stats.ai.calls).toBe(3);
    expect(stats.ai.totalInputTokens).toBe(500);
    expect(stats.ai.totalOutputTokens).toBe(200);
    expect(stats.ai.totalCostCents).toBe(25);
    expect(stats.ai.byChannel.sms.calls).toBe(2);
    expect(stats.ai.byPurpose.main_agent).toEqual({ calls: 2, costCents: 20 });
    expect(stats.tools).toEqual([
      { name: "create_quote", invocations: 2 },
      { name: "relay_to_customer", invocations: 1 },
    ]);
    expect(stats.transport.smsSent).toBe(4);
    expect(stats.transport.emailsSent).toBe(2);
    expect(stats.transport.totalCostCents).toBe(10);
  });

  it("returns zeros when tenant has no usage rows", async () => {
    setupEmptyMocks();

    const { loadUsageStats } = await import("@/lib/settings/usage-stats");
    const stats = await loadUsageStats(TENANT_A);

    expect(stats.ai.calls).toBe(0);
    expect(stats.ai.totalCostCents).toBe(0);
    expect(stats.plan.monthlyTokenAllowance).toBeNull();
    expect(stats.tools).toEqual([]);
  });
});

describe("usageTierFromPlan", () => {
  it("reads the badge from the live Village plan, not comms preferences", async () => {
    const { usageTierFromPlan } = await import("@/lib/settings/usage-stats");
    expect(usageTierFromPlan({ tier: "FREE", planSource: null })).toBe("free");
    expect(usageTierFromPlan({ tier: "GROWTH", planSource: "stripe" })).toBe("growth");
    expect(usageTierFromPlan({ tier: "GROWTH", planSource: "apple" })).toBe("growth");
    expect(usageTierFromPlan({ tier: "SCALE", planSource: "stripe" })).toBe("scale");
  });

  it("shows beta accounts as Beta whatever their tier", async () => {
    const { usageTierFromPlan } = await import("@/lib/settings/usage-stats");
    expect(usageTierFromPlan({ tier: "FREE", planSource: "beta" })).toBe("beta");
    expect(usageTierFromPlan({ tier: "SCALE", planSource: "beta" })).toBe("beta");
  });

  it("falls back to Free for a missing or unknown tier", async () => {
    const { usageTierFromPlan } = await import("@/lib/settings/usage-stats");
    expect(usageTierFromPlan({ tier: null, planSource: null })).toBe("free");
    expect(usageTierFromPlan({ tier: "MYSTERY", planSource: null })).toBe("free");
  });

  it("a paying owner whose comms row still says free gets the paid badge", async () => {
    setupEmptyMocks();
    mockProviderPreferencesFindUnique.mockResolvedValue({
      tier: "free",
      monthlyTokenAllowance: BigInt(0),
    });
    mockLoadProviderPlan.mockResolvedValue({ tier: "GROWTH", planSource: "stripe" });
    const { loadUsageStats } = await import("@/lib/settings/usage-stats");
    const stats = await loadUsageStats(TENANT_A, new Date("2026-11-22T12:00:00Z"));
    expect(stats.plan.tier).toBe("growth");
  });
});
