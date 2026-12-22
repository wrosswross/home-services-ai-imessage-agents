import { beforeEach, describe, expect, it, vi } from "vitest";

const findUnique = vi.fn();
const upsert = vi.fn();
const update = vi.fn();

vi.mock("@/records/lib/prisma", () => ({
  prisma: {
    mcpRateLimitBucket: {
      findUnique: (...a: unknown[]) => findUnique(...a),
      upsert: (...a: unknown[]) => upsert(...a),
      update: (...a: unknown[]) => update(...a),
    },
  },
}));

describe("checkMcpRateLimit", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("allows the first call in a new window", async () => {
    findUnique.mockResolvedValue(null);
    upsert.mockResolvedValue({});
    const { checkMcpRateLimit } = await import("@/records/lib/mcp/rate-limit");
    await expect(checkMcpRateLimit("mcp:g1", 60, 60_000)).resolves.toEqual({
      ok: true,
    });
    expect(upsert).toHaveBeenCalled();
  });

  it("blocks when count is at max", async () => {
    findUnique.mockResolvedValue({
      key: "mcp:g1",
      windowStart: new Date(),
      count: 60,
    });
    const { checkMcpRateLimit } = await import("@/records/lib/mcp/rate-limit");
    const result = await checkMcpRateLimit("mcp:g1", 60, 60_000);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.retryAfterSec).toBeGreaterThan(0);
    }
  });
});
