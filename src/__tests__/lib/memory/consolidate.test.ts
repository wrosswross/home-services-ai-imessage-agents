import { describe, it, expect, vi, beforeEach } from "vitest";

const mockCallClaude = vi.hoisted(() => vi.fn());
const mockFindManyEntries = vi.hoisted(() => vi.fn());
const mockFindManyEvents = vi.hoisted(() => vi.fn());
const mockActorFindUnique = vi.hoisted(() => vi.fn());
const mockActorUpdate = vi.hoisted(() => vi.fn());
const mockLoggerWarn = vi.hoisted(() => vi.fn());

vi.mock("@/lib/claude", () => ({
  callClaude: mockCallClaude,
  CLAUDE_MAIN_AGENT: "claude-sonnet-4-6",
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    customerMemoryEntry: { findMany: mockFindManyEntries },
    conversationEvent: { findMany: mockFindManyEvents },
    actor: { findUnique: mockActorFindUnique, update: mockActorUpdate },
  },
}));

vi.mock("@/lib/logger", () => ({
  logger: {
    warn: mockLoggerWarn,
    info: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  },
}));

import {
  consolidateCustomerMemory,
  loadMemorySummary,
} from "@/lib/memory/consolidate";
import type { Ctx } from "@/lib/resolver";

const TENANT_ID = "tenant-abc";
const CUSTOMER_ACTOR_ID = "actor-customer-1";

const CTX: Ctx = Object.freeze({
  conversationId: "consolidation",
  mode: "provider_dm" as const,
  channel: "sms" as const,
  tenantId: TENANT_ID,
  actorId: CUSTOMER_ACTOR_ID,
  role: "ai" as const,
  participants: [],
  scopedToProviderProfileId: null,
});

const REALISTIC_SUMMARY = `Identity: Karen Miller, +15551234567, karen@example.com, ZIP 30301

Preferences: Prefers Thursday mornings for service visits. Likes text confirmations before arrival.

Pricing: Standard lawn care rate $45/visit. 10% loyalty discount applied since Jan 2026.

Logistics: Backyard gate code is 4421. Dog (Baxter) is friendly but must be inside during mowing.

Relationship Notes: Long-standing customer since 2024. Referred two neighbors.

Recent Activity: Quote sent for fence repair on May 15. Awaiting response.`;

function makeEntry(overrides: Record<string, unknown> = {}) {
  return {
    source: "provider_chat",
    category: "preference",
    content: "Prefers Thursday mornings",
    confidence: 0.9,
    createdAt: new Date("2026-04-01"),
    ...overrides,
  };
}

const FIVE_ENTRIES = [
  makeEntry({ category: "preference", content: "Prefers Thursday mornings" }),
  makeEntry({ category: "pricing", content: "Standard rate $45/visit", source: "homeowner_sms" }),
  makeEntry({ category: "logistics", content: "Gate code 4421", source: "provider_email" }),
  makeEntry({ category: "relationship", content: "Referred two neighbors", source: "crm_note" }),
  makeEntry({ category: "standing_instruction", content: "Dog must be inside during mowing", source: "observation" }),
];

beforeEach(() => {
  vi.clearAllMocks();
  mockFindManyEvents.mockResolvedValue([]);
  mockActorFindUnique.mockResolvedValue({
    firstName: "Karen",
    lastName: "Miller",
    phoneE164: "+15551234567",
    email: "karen@example.com",
    zip: "30301",
    inferredFacts: {},
  });
  mockActorUpdate.mockResolvedValue({});
});

describe("consolidateCustomerMemory", () => {
  it("produces coherent summary from 5 mixed-source entries using CLAUDE_MAIN_AGENT", async () => {
    mockFindManyEntries.mockResolvedValue(FIVE_ENTRIES);
    mockCallClaude.mockResolvedValue({
      content: REALISTIC_SUMMARY,
      toolUses: [],
      stopReason: "end_turn",
      usage: { inputTokens: 200, outputTokens: 150, cachedInputTokens: 0, cacheCreationTokens: 0 },
    });

    const result = await consolidateCustomerMemory(TENANT_ID, CUSTOMER_ACTOR_ID, CTX);

    expect(result.summary).toBe(REALISTIC_SUMMARY);
    expect(result.entryCount).toBe(5);
    expect(result.tokenEstimate).toBeLessThanOrEqual(400);

    expect(mockCallClaude).toHaveBeenCalledOnce();
    const callArgs = mockCallClaude.mock.calls[0]![0];
    expect(callArgs.model).toBe("claude-sonnet-4-6");
    expect(callArgs.purpose).toBe("memory_consolidation");
  });

  it("passes all facts to Claude in the user message", async () => {
    mockFindManyEntries.mockResolvedValue(FIVE_ENTRIES);
    mockCallClaude.mockResolvedValue({
      content: REALISTIC_SUMMARY,
      toolUses: [],
      stopReason: "end_turn",
      usage: { inputTokens: 200, outputTokens: 150, cachedInputTokens: 0, cacheCreationTokens: 0 },
    });

    await consolidateCustomerMemory(TENANT_ID, CUSTOMER_ACTOR_ID, CTX);

    const userMessage = mockCallClaude.mock.calls[0]![0].messages[0].content as string;
    expect(userMessage).toContain("Prefers Thursday mornings");
    expect(userMessage).toContain("Standard rate $45/visit");
    expect(userMessage).toContain("Gate code 4421");
    expect(userMessage).toContain("Referred two neighbors");
    expect(userMessage).toContain("Dog must be inside during mowing");
    expect(userMessage).toContain("5 total");
  });

  it("excludes superseded entries (validUntil set)", async () => {
    // The Prisma query filters by validUntil: null, so superseded entries
    // should never appear. We verify the query WHERE clause is correct by
    // only returning active entries and checking the count.
    mockFindManyEntries.mockResolvedValue(FIVE_ENTRIES);
    mockCallClaude.mockResolvedValue({
      content: "Summary of 5 entries",
      toolUses: [],
      stopReason: "end_turn",
      usage: { inputTokens: 100, outputTokens: 50, cachedInputTokens: 0, cacheCreationTokens: 0 },
    });

    const result = await consolidateCustomerMemory(TENANT_ID, CUSTOMER_ACTOR_ID, CTX);

    expect(result.entryCount).toBe(5);

    // Verify the query was called with validUntil: null filter
    expect(mockFindManyEntries).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          tenantId: TENANT_ID,
          customerActorId: CUSTOMER_ACTOR_ID,
          validUntil: null,
        }),
      }),
    );
  });

  it("returns empty summary with no callClaude call when no entries exist", async () => {
    mockFindManyEntries.mockResolvedValue([]);

    const result = await consolidateCustomerMemory(TENANT_ID, CUSTOMER_ACTOR_ID, CTX);

    expect(result.summary).toBe("");
    expect(result.entryCount).toBe(0);
    expect(result.tokenEstimate).toBe(0);
    expect(mockCallClaude).not.toHaveBeenCalled();
  });

  it("caches summary in Actor.inferredFacts keyed by tenantId", async () => {
    mockFindManyEntries.mockResolvedValue(FIVE_ENTRIES);
    mockCallClaude.mockResolvedValue({
      content: "Cached summary content",
      toolUses: [],
      stopReason: "end_turn",
      usage: { inputTokens: 100, outputTokens: 30, cachedInputTokens: 0, cacheCreationTokens: 0 },
    });

    await consolidateCustomerMemory(TENANT_ID, CUSTOMER_ACTOR_ID, CTX);

    expect(mockActorUpdate).toHaveBeenCalledOnce();
    const updateArgs = mockActorUpdate.mock.calls[0]![0];
    expect(updateArgs.where).toEqual({ id: CUSTOMER_ACTOR_ID });

    const facts = updateArgs.data.inferredFacts as Record<string, unknown>;
    const cached = facts[`memorySummary:${TENANT_ID}`] as {
      summary: string;
      entryCount: number;
      tokenEstimate: number;
      consolidatedAt: string;
    };
    expect(cached.summary).toBe("Cached summary content");
    expect(cached.entryCount).toBe(5);
    expect(cached.tokenEstimate).toBeGreaterThan(0);
    expect(cached.consolidatedAt).toBeTruthy();
  });

  it("loadMemorySummary returns cached summary after consolidation", async () => {
    const cachedFacts = {
      [`memorySummary:${TENANT_ID}`]: {
        summary: "Round-trip summary",
        entryCount: 3,
        tokenEstimate: 50,
        consolidatedAt: "2026-05-20T12:00:00.000Z",
      },
    };

    mockActorFindUnique.mockResolvedValue({ inferredFacts: cachedFacts });

    const summary = await loadMemorySummary(TENANT_ID, CUSTOMER_ACTOR_ID);
    expect(summary).toBe("Round-trip summary");
  });

  it("loadMemorySummary returns null when no summary is cached", async () => {
    mockActorFindUnique.mockResolvedValue({ inferredFacts: {} });

    const summary = await loadMemorySummary(TENANT_ID, CUSTOMER_ACTOR_ID);
    expect(summary).toBeNull();
  });

  it("logs warning when summary exceeds 400 token estimate", async () => {
    mockFindManyEntries.mockResolvedValue(FIVE_ENTRIES);

    // 1601+ chars → ceil(1601/4) = 401 tokens, exceeding the 400 threshold
    const longSummary = "x".repeat(1601);
    mockCallClaude.mockResolvedValue({
      content: longSummary,
      toolUses: [],
      stopReason: "end_turn",
      usage: { inputTokens: 200, outputTokens: 400, cachedInputTokens: 0, cacheCreationTokens: 0 },
    });

    await consolidateCustomerMemory(TENANT_ID, CUSTOMER_ACTOR_ID, CTX);

    expect(mockLoggerWarn).toHaveBeenCalledWith(
      "memory.consolidate.summary_too_long",
      expect.objectContaining({
        tenantId: TENANT_ID,
        customerActorId: CUSTOMER_ACTOR_ID,
        tokenEstimate: expect.any(Number),
      }),
    );
    const warnedEstimate = mockLoggerWarn.mock.calls[0]![1].tokenEstimate as number;
    expect(warnedEstimate).toBeGreaterThan(400);
  });
});
