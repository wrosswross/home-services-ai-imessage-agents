import { describe, it, expect, vi, beforeEach } from "vitest";

const mockRespondToQuote = vi.hoisted(() => vi.fn());
const mockActorFindUnique = vi.hoisted(() => vi.fn());

vi.mock("@/lib/provider/public-write", () => ({
  respondToQuote: mockRespondToQuote,
}));
vi.mock("@/lib/prisma", () => ({
  prisma: { actor: { findUnique: mockActorFindUnique } },
}));
vi.mock("@/lib/context", () => ({
  requireCtx: vi.fn(() => ({
    tenantId: "tenant-A",
    conversationId: "conv-1",
    mode: "homeowner_dm",
    channel: "email",
    actorId: "actor-homeowner-1",
    role: "homeowner",
    participants: [],
    scopedToProviderProfileId: null,
  })),
}));
vi.mock("@/lib/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import { respondToQuoteTool } from "@/lib/tools/homeowner/respond-to-quote";

const handler = (
  respondToQuoteTool as { handler: (i: unknown, o: unknown) => Promise<string> }
).handler;

beforeEach(() => {
  vi.clearAllMocks();
  mockActorFindUnique.mockResolvedValue({
    phoneE164: "+14045550101",
    email: "priya@example.com",
  });
});

describe("respond_to_quote", () => {
  it("passes the homeowner's phone and email to respondToQuote", async () => {
    mockRespondToQuote.mockResolvedValueOnce({
      id: "quote-1",
      customerName: "Priya Shah",
      totalCents: 15000,
      status: "declined",
    });

    const result = await handler({ response: "declined" }, null);

    expect(mockRespondToQuote).toHaveBeenCalledWith({
      tenantId: "tenant-A",
      response: "declined",
      customerPhone: "+14045550101",
      customerEmail: "priya@example.com",
    });
    expect(result).toContain("declined");
    expect(result).toContain("Priya Shah");
  });

  it("tells the agent to relay manually when no matching quote is found", async () => {
    mockRespondToQuote.mockResolvedValueOnce(null);

    const result = await handler({ response: "accepted" }, null);

    expect(result).toMatch(/couldn't find an open quote/i);
  });

  it("fails gracefully when the write throws", async () => {
    mockRespondToQuote.mockRejectedValueOnce(new Error("db down"));

    const result = await handler({ response: "accepted" }, null);

    expect(result).toMatch(/couldn't update the quote status/i);
  });

  it("handles a missing actor record without throwing", async () => {
    mockActorFindUnique.mockResolvedValueOnce(null);
    mockRespondToQuote.mockResolvedValueOnce(null);

    const result = await handler({ response: "accepted" }, null);

    expect(mockRespondToQuote).toHaveBeenCalledWith(
      expect.objectContaining({ customerPhone: null, customerEmail: null }),
    );
    expect(result).toMatch(/couldn't find an open quote/i);
  });
});
