import { describe, it, expect, vi, beforeEach } from "vitest";

const mockCallClaude = vi.hoisted(() => vi.fn());
const mockFindManyEntries = vi.hoisted(() => vi.fn());
const mockFindManyEvents = vi.hoisted(() => vi.fn());
const mockActorFindUnique = vi.hoisted(() => vi.fn());
const mockActorUpdate = vi.hoisted(() => vi.fn());

vi.mock("@/lib/claude", async () => {
  const actual = await vi.importActual<typeof import("@/lib/claude")>(
    "@/lib/claude",
  );
  return {
    ...actual,
    callClaude: mockCallClaude,
  };
});

vi.mock("@/lib/prisma", () => ({
  prisma: {
    customerMemoryEntry: { findMany: mockFindManyEntries },
    conversationEvent: { findMany: mockFindManyEvents },
    actor: { findUnique: mockActorFindUnique, update: mockActorUpdate },
  },
}));

vi.mock("@/lib/logger", () => ({
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import {
  CLAUDE_HAIKU,
  CLAUDE_MAIN_AGENT,
  CLAUDE_SONNET,
} from "@/lib/claude";
import { consolidateCustomerMemory } from "@/lib/memory/consolidate";
import type { Ctx } from "@/lib/resolver";

const CTX: Ctx = Object.freeze({
  conversationId: "consolidation",
  mode: "provider_dm" as const,
  channel: "sms" as const,
  tenantId: "tenant-1",
  actorId: "actor-1",
  role: "ai" as const,
  participants: [],
  scopedToProviderProfileId: null,
});

beforeEach(() => {
  vi.clearAllMocks();
  mockFindManyEntries.mockResolvedValue([
    {
      source: "provider_chat",
      category: "preference",
      content: "Prefers mornings",
      confidence: 0.9,
      createdAt: new Date("2026-04-01"),
    },
  ]);
  mockFindManyEvents.mockResolvedValue([]);
  mockActorFindUnique.mockResolvedValue({
    firstName: "Karen",
    lastName: null,
    phoneE164: null,
    email: null,
    zip: null,
    inferredFacts: {},
  });
  mockActorUpdate.mockResolvedValue({});
  mockCallClaude.mockResolvedValue({
    content: "Identity: Karen\nPreferences: mornings",
    toolUses: [],
    stopReason: "end_turn",
    usage: {
      inputTokens: 10,
      outputTokens: 20,
      cachedInputTokens: 0,
      cacheCreationTokens: 0,
    },
  });
});

describe("consolidation model", () => {
  it("CLAUDE_MAIN_AGENT is Sonnet, not Haiku", () => {
    expect(CLAUDE_MAIN_AGENT).toBe(CLAUDE_SONNET);
    expect(CLAUDE_MAIN_AGENT).not.toBe(CLAUDE_HAIKU);
  });

  it("consolidateCustomerMemory calls Claude with CLAUDE_MAIN_AGENT", async () => {
    await consolidateCustomerMemory("tenant-1", "actor-1", CTX);

    expect(mockCallClaude).toHaveBeenCalledOnce();
    const args = mockCallClaude.mock.calls[0]![0] as { model: string };
    expect(args.model).toBe(CLAUDE_MAIN_AGENT);
    expect(args.model).not.toBe(CLAUDE_HAIKU);
  });
});
