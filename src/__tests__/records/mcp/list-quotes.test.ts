import { beforeEach, describe, expect, it, vi } from "vitest";

const quoteCount = vi.fn();
const quoteFindMany = vi.fn();
const getProviderPlanAccess = vi.fn();
const hasProviderPlanFeature = vi.fn();

vi.mock("@/records/lib/prisma", () => ({
  prisma: {
    quote: {
      count: (...a: unknown[]) => quoteCount(...a),
      findMany: (...a: unknown[]) => quoteFindMany(...a),
    },
  },
}));

vi.mock("@/records/lib/tier/provider-access", () => ({
  getProviderPlanAccess: (...a: unknown[]) => getProviderPlanAccess(...a),
}));

vi.mock("@/records/lib/tier/features", async () => {
  const actual = await vi.importActual<typeof import("@/records/lib/tier/features")>("@/records/lib/tier/features");
  return {
    ...actual,
    hasProviderPlanFeature: (...a: unknown[]) => hasProviderPlanFeature(...a),
  };
});

vi.mock("@/records/lib/site-url", () => ({
  getSiteUrl: () => "https://village.example.com",
}));

const ctxA = {
  providerProfileId: "profile-a",
  userId: "user-a",
  stytchUserId: "stytch-a",
  scopes: ["village:read"],
  grantId: "grant-a",
  clientId: "client-a",
};

describe("list_quotes", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    getProviderPlanAccess.mockResolvedValue({
      tier: "GROWTH",
      isStudent: false,
      studentStatusVerified: false,
    });
    hasProviderPlanFeature.mockReturnValue(true);
  });

  it("includes public viewer URL and scopes queries to the provider", async () => {
    quoteCount.mockResolvedValue(1);
    quoteFindMany.mockResolvedValue([
      {
        id: "quote-1",
        customerName: "Pat",
        status: "sent",
        totalCents: 8500,
        token: "tok-quote",
        validUntil: null,
        sentAt: new Date("2026-07-10T12:00:00.000Z"),
        viewedAt: null,
        createdAt: new Date("2026-07-09T12:00:00.000Z"),
      },
    ]);

    const { listQuotes } = await import("@/records/lib/mcp/tools/list-quotes");
    const result = await listQuotes(ctxA, {});
    const payload = JSON.parse(result.content[0]?.text ?? "") as {
      quotes: Array<{ publicUrl: string; customerLink: string; totalCents: number }>;
      total: number;
    };

    expect(payload.total).toBe(1);
    expect(payload.quotes[0]?.publicUrl).toBe(
      "https://village.example.com/quotes/tok-quote?preview=1",
    );
    expect(payload.quotes[0]?.customerLink).toBe("https://village.example.com/quotes/tok-quote");
    expect(payload.quotes[0]?.totalCents).toBe(8500);
    expect(quoteFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ providerProfileId: "profile-a" }),
        orderBy: { createdAt: "desc" },
      }),
    );
    expect(quoteCount).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ providerProfileId: "profile-a" }),
      }),
    );
  });

  it("returns a plan gate error when quotes feature is missing", async () => {
    // FREE / SOLO_OPERATOR_FEATURES omits "quotes" (Lite-equivalent).
    getProviderPlanAccess.mockResolvedValue({
      tier: "FREE",
      isStudent: false,
      studentStatusVerified: false,
    });
    hasProviderPlanFeature.mockReturnValue(false);

    const { listQuotes } = await import("@/records/lib/mcp/tools/list-quotes");
    const result = await listQuotes(ctxA, {});

    expect(result.isError).toBe(true);
    const payload = JSON.parse(result.content[0]?.text ?? "") as {
      summary: string;
      plansUrl: string;
    };
    expect(payload.summary).toBe("Quotes aren't included in this business's Village plan.");
    // An informational page only, never a checkout (OpenAI app rules 5.1).
    expect(payload.plansUrl).toMatch(/\/plans$/);
    expect(payload.summary).not.toMatch(/upgrade/i);
    expect(hasProviderPlanFeature).toHaveBeenCalledWith(
      expect.objectContaining({ tier: "FREE" }),
      "quotes",
    );
    expect(quoteFindMany).not.toHaveBeenCalled();
    expect(quoteCount).not.toHaveBeenCalled();
  });
});
