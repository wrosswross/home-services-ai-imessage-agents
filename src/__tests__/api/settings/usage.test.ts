import { describe, it, expect, vi, beforeEach } from "vitest";

const mockLoadUsageStats = vi.hoisted(() => vi.fn());

vi.mock("@/lib/settings/usage-stats", () => ({
  loadUsageStats: mockLoadUsageStats,
}));

vi.mock("@/lib/env", () => ({
  env: {
    NODE_ENV: "test",
    DATABASE_URL: "postgresql://user:pass@host:5432/db",
    DIRECT_URL: "postgresql://user:pass@host:5432/db",
    NEXT_PUBLIC_SUPABASE_URL: "https://example.supabase.co",
    NEXT_PUBLIC_SUPABASE_ANON_KEY: "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.test",
    INNGEST_EVENT_KEY: "test-key",
    INNGEST_SIGNING_KEY: "test-signing",
    APP_URL: "http://localhost:3000",
  },
}));

const TENANT_A = "11111111-1111-4111-8111-111111111111";
const TENANT_B = "22222222-2222-4222-8222-222222222222";

function authedRequest(tenantId: string) {
  return new Request("http://localhost/api/settings/usage", {
    headers: { "X-Village-Tenant-Id": tenantId },
  });
}

const SAMPLE_USAGE = {
  period: {
    start: "2026-06-01T00:00:00.000Z",
    end: "2026-07-01T00:00:00.000Z",
  },
  plan: { tier: "free" as const, monthlyTokenAllowance: null },
  ai: {
    calls: 1,
    totalInputTokens: 100,
    totalOutputTokens: 50,
    totalCachedInputTokens: 0,
    totalCostCents: 1,
    byChannel: {
      sms: {
        calls: 1,
        inputTokens: 100,
        outputTokens: 50,
        cachedInputTokens: 0,
        costCents: 1,
      },
      email: {
        calls: 0,
        inputTokens: 0,
        outputTokens: 0,
        cachedInputTokens: 0,
        costCents: 0,
      },
    },
    byPurpose: { main_agent: { calls: 1, costCents: 1 } },
  },
  tools: [{ name: "get_today_schedule", invocations: 1 }],
  transport: { smsSent: 1, emailsSent: 0, totalCostCents: 0 },
};

beforeEach(() => {
  vi.clearAllMocks();
});

describe("GET /api/settings/usage", () => {
  it("returns usage for the authenticated tenant only", async () => {
    mockLoadUsageStats.mockResolvedValueOnce(SAMPLE_USAGE);

    const { GET } = await import("@/app/api/settings/usage/route");
    const res = await GET(authedRequest(TENANT_A));
    expect(res).toBeDefined();
    const body = await res!.json();

    expect(res!.status).toBe(200);
    expect(mockLoadUsageStats).toHaveBeenCalledWith(TENANT_A);
    expect(body.ai.calls).toBe(1);
  });

  it("scopes a different tenant to its own id", async () => {
    mockLoadUsageStats.mockResolvedValueOnce({
      ...SAMPLE_USAGE,
      ai: { ...SAMPLE_USAGE.ai, calls: 99 },
    });

    const { GET } = await import("@/app/api/settings/usage/route");
    await GET(authedRequest(TENANT_B));

    expect(mockLoadUsageStats).toHaveBeenCalledWith(TENANT_B);
    expect(mockLoadUsageStats).not.toHaveBeenCalledWith(TENANT_A);
  });

  it("rejects unauthenticated requests", async () => {
    const { GET } = await import("@/app/api/settings/usage/route");
    const res = await GET(new Request("http://localhost/api/settings/usage"));

    expect(res!.status).toBe(401);
    expect(mockLoadUsageStats).not.toHaveBeenCalled();
  });
});
