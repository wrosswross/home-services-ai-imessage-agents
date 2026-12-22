import { describe, it, expect, vi, beforeEach } from "vitest";

const mockConversationContext = vi.hoisted(() => ({
  findUnique: vi.fn().mockResolvedValue(null),
  upsert: vi.fn().mockResolvedValue({}),
}));

const mockBusinessDirectiveCreate = vi.hoisted(() => vi.fn().mockResolvedValue({}));
const mockMemoryCreate = vi.hoisted(() => vi.fn().mockResolvedValue({}));
const mockActorFindFirst = vi.hoisted(() => vi.fn());
const mockLookupCustomer = vi.hoisted(() => vi.fn());

vi.mock("@/lib/context", () => ({
  requireCtx: vi.fn(() => ({
    tenantId: "tenant-A",
    conversationId: "conv-42",
    mode: "provider_dm",
    channel: "sms",
    actorId: "actor-1",
    role: "provider",
    participants: [],
    scopedToProviderProfileId: null,
  })),
  ctxStore: { run: vi.fn((_ctx: unknown, fn: () => unknown) => fn()) },
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    conversationContext: mockConversationContext,
    businessDirective: { create: mockBusinessDirectiveCreate },
    customerMemoryEntry: { create: mockMemoryCreate },
    actor: { findFirst: mockActorFindFirst },
  },
}));

vi.mock("@/lib/provider/provider-data", () => ({
  lookupCustomer: (...args: unknown[]) => mockLookupCustomer(...args),
}));

import { recordProviderFact } from "@/lib/tools/provider/record-provider-fact";

const handler = (
  recordProviderFact as { handler: (i: unknown, o: unknown) => Promise<string> }
).handler;

beforeEach(() => vi.clearAllMocks());

describe("record_provider_fact", () => {
  it("writes durable general facts to BusinessDirective (all_customers)", async () => {
    const result = await handler(
      { key: "preferred_sign_off", value: "Thanks, Drew" },
      null,
    );
    expect(result).toContain("standing business fact");
    expect(mockBusinessDirectiveCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        tenantId: "tenant-A",
        scope: "all_customers",
        content: "preferred sign off: Thanks, Drew",
        sourceConversationId: "conv-42",
      }),
    });
    expect(mockConversationContext.upsert).not.toHaveBeenCalled();
  });

  it("writes customer-named facts to CustomerMemoryEntry", async () => {
    mockLookupCustomer.mockResolvedValueOnce([{ userId: "user-karen" }]);
    mockActorFindFirst.mockResolvedValueOnce({ id: "actor-karen" });

    const result = await handler(
      {
        key: "gate_code",
        value: "4421",
        customerName: "Karen",
      },
      null,
    );

    expect(result).toContain("that customer");
    expect(mockMemoryCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        tenantId: "tenant-A",
        customerActorId: "actor-karen",
        writtenBy: "provider",
        content: "gate code: 4421",
      }),
    });
    expect(mockBusinessDirectiveCreate).not.toHaveBeenCalled();
  });

  it("keeps ephemeral / scratch_ keys in ConversationContext only", async () => {
    const result = await handler(
      { key: "scratch_draft_note", value: "thinking out loud" },
      null,
    );
    expect(result).toContain("this conversation only");
    expect(mockConversationContext.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { conversationId: "conv-42" },
      }),
    );
    expect(mockBusinessDirectiveCreate).not.toHaveBeenCalled();
  });

  it("merges ephemeral fact with existing conversation facts", async () => {
    mockConversationContext.findUnique.mockResolvedValueOnce({
      collectedFacts: { existing_key: "existing value" },
      conversationId: "conv-42",
      id: "ctx-1",
      activeNeed: null,
      pendingAsks: [],
      updatedAt: new Date(),
    });
    await handler({ key: "temp_note", value: "new value", ephemeral: true }, null);
    const upsertCall = mockConversationContext.upsert.mock.calls[0]![0];
    const updateFacts = (upsertCall as { update?: { collectedFacts: Record<string, string> } })
      .update?.collectedFacts;
    expect(updateFacts?.existing_key).toBe("existing value");
    expect(updateFacts?.temp_note).toBe("new value");
  });
});
