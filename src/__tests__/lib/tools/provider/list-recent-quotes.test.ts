import { describe, it, expect, vi, beforeEach } from "vitest";

const mockListRecentQuotes = vi.hoisted(() => vi.fn());

vi.mock("@/lib/provider/provider-data", () => ({
  listRecentQuotes: mockListRecentQuotes,
}));

vi.mock("@/lib/context", () => ({
  requireCtx: vi.fn(() => ({
    tenantId: "tenant-A",
    conversationId: "conv-1",
    mode: "provider_dm",
    channel: "sms",
    actorId: "actor-1",
    role: "provider",
    participants: [],
    scopedToProviderProfileId: null,
  })),
  ctxStore: { run: vi.fn((_ctx: unknown, fn: () => unknown) => fn()) },
}));

import { listRecentQuotes as listRecentQuotesTool } from "@/lib/tools/provider/list-recent-quotes";
import { normalizeToolHandlerResult } from "@/lib/tools/shared/tool-ui-output";

const rawHandler = (
  listRecentQuotesTool as { handler: (i: unknown, o: unknown) => Promise<unknown> }
).handler;
const handler = async (...args: Parameters<typeof rawHandler>): Promise<string> =>
  normalizeToolHandlerResult(await rawHandler(...args)).text;

beforeEach(() => {
  vi.clearAllMocks();
  mockListRecentQuotes.mockResolvedValue([]);
});

describe("list_recent_quotes", () => {
  it("passes tenantId from ctx to listRecentQuotes", async () => {
    await handler({ limit: 5 }, null);
    expect(mockListRecentQuotes).toHaveBeenCalledWith("tenant-A", 5, undefined);
  });

  it("returns no-quotes message when empty", async () => {
    const result = await handler({ limit: 5 }, null);
    expect(result).toMatch(/No quotes/);
  });

  it("includes summary header with count and formats money correctly", async () => {
    const sentDate = new Date(Date.now() - 3 * 24 * 60 * 60 * 1000);
    mockListRecentQuotes.mockResolvedValueOnce([
      {
        id: "q-1",
        customerName: "Maya Patel",
        customerPhone: null,
        customerEmail: "maya@example.com",
        status: "sent",
        totalCents: 125000,
        sentAt: sentDate,
        viewedAt: null,
        respondedAt: null,
        createdAt: sentDate,
        validUntil: null,
      },
    ]);
    const result = await handler({ limit: 5 }, null);
    expect(result).toMatch(/Showing 1 quote/);
    expect(result).toMatch(/Maya Patel/);
    expect(result).toMatch(/maya@example.com/);
    expect(result).toMatch(/1,250/);
  });

  it("passes status filter when status is provided", async () => {
    await handler({ limit: 5, status: "sent" }, null);
    expect(mockListRecentQuotes).toHaveBeenCalledWith("tenant-A", 5, ["sent"]);
  });

  it("adversarial: tenantId from ctx only", async () => {
    await handler({ limit: 5 }, null);
    expect(mockListRecentQuotes).toHaveBeenCalledWith("tenant-A", expect.any(Number), undefined);
  });
});
