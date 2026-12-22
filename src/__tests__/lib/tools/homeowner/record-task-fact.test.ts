import { describe, it, expect, vi, beforeEach } from "vitest";

const mockUpsert = vi.hoisted(() => vi.fn().mockResolvedValue({}));
const mockFindUnique = vi.hoisted(() => vi.fn().mockResolvedValue(null));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    conversationContext: { upsert: mockUpsert, findUnique: mockFindUnique },
  },
}));

vi.mock("@/lib/context", () => ({
  requireCtx: vi.fn().mockReturnValue({
    conversationId: "conv-1", tenantId: "t-1", actorId: "a-1",
    mode: "homeowner_dm", channel: "sms", role: "homeowner",
    participants: [], scopedToProviderProfileId: null,
  }),
  ctxStore: { run: vi.fn((_, fn) => fn()) },
}));

import { recordTaskFact } from "@/lib/tools/homeowner/record-task-fact";

// Cast handler to bypass AgentKit Options type in tests
const callHandler = (input: { key: string; value: string }) =>
  (recordTaskFact.handler as (i: unknown, o: unknown) => Promise<unknown>)(input, {});

beforeEach(() => vi.clearAllMocks());

describe("recordTaskFact", () => {
  it("upserts collectedFacts with the new key-value pair", async () => {
    mockFindUnique.mockResolvedValueOnce({ collectedFacts: { existing_key: "old value" } });

    const result = await callHandler({ key: "issue_description", value: "leaky faucet" });

    expect(result).toBe("noted");
    expect(mockUpsert).toHaveBeenCalledOnce();
    const call = mockUpsert.mock.calls[0]![0];
    expect(call.update.collectedFacts).toMatchObject({
      existing_key: "old value",
      issue_description: "leaky faucet",
    });
  });

  it("creates a new context row when none exists", async () => {
    mockFindUnique.mockResolvedValueOnce(null);

    await callHandler({ key: "zip", value: "30301" });

    const call = mockUpsert.mock.calls[0]![0];
    expect(call.create.collectedFacts).toEqual({ zip: "30301" });
  });
});
