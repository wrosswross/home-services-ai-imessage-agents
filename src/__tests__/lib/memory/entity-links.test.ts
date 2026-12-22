import { describe, it, expect, vi, beforeEach } from "vitest";

const mockCallClaude = vi.hoisted(() => vi.fn());
const mockFindFirstMemory = vi.hoisted(() => vi.fn());
const mockFindFirstDirective = vi.hoisted(() => vi.fn());
const mockCreateMemory = vi.hoisted(() => vi.fn());
const mockFindManyMemory = vi.hoisted(() => vi.fn());
const mockInngestSend = vi.hoisted(() => vi.fn());
const mockLookupCustomer = vi.hoisted(() => vi.fn());

vi.mock("@/lib/claude", async () => ({
  ...(await vi.importActual<typeof import("@/lib/claude")>("@/lib/claude")),
  callClaude: mockCallClaude,
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    customerMemoryEntry: {
      findFirst: mockFindFirstMemory,
      create: mockCreateMemory,
      findMany: mockFindManyMemory,
    },
    businessDirective: { findFirst: mockFindFirstDirective },
    actor: { findFirst: vi.fn() },
  },
}));

vi.mock("@/inngest/client", () => ({
  inngest: { send: mockInngestSend },
}));

vi.mock("@/lib/provider/provider-data", () => ({
  lookupCustomer: mockLookupCustomer,
}));

vi.mock("@/lib/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import { extractMemoryEntries } from "@/lib/memory/extract";
import type { Ctx } from "@/lib/resolver";

const TENANT = "11111111-1111-4111-8111-111111111111";
const ACTOR = "22222222-2222-4222-8222-222222222222";
const BOOKING = "33333333-3333-4333-8333-333333333333";
const CREW = "44444444-4444-4444-8444-444444444444";

const CTX: Ctx = Object.freeze({
  conversationId: "conv-1",
  mode: "provider_dm" as const,
  channel: "sms" as const,
  tenantId: TENANT,
  actorId: ACTOR,
  role: "ai" as const,
  participants: [],
  scopedToProviderProfileId: null,
});

beforeEach(() => {
  vi.clearAllMocks();
  mockFindFirstMemory.mockResolvedValue(null);
  mockFindFirstDirective.mockResolvedValue(null);
  mockCreateMemory.mockResolvedValue({ id: "mem-1" });
  mockFindManyMemory.mockResolvedValue([{ customerActorId: ACTOR }]);
  mockInngestSend.mockResolvedValue(undefined);
  mockLookupCustomer.mockResolvedValue([]);
});

describe("memory entity links", () => {
  it("round-trips bookingId, propertyKey, and crewMemberId on create", async () => {
    mockCallClaude.mockResolvedValue({
      content: JSON.stringify([
        {
          type: "customer_memory",
          customerIdentifier: null,
          content: "Same address as the Thompson job last spring",
          category: "logistics",
          supersedes: null,
          bookingId: BOOKING,
          propertyKey: "123 Oak St",
          crewMemberId: CREW,
        },
      ]),
      toolUses: [],
      stopReason: "end_turn",
      usage: {
        inputTokens: 10,
        outputTokens: 20,
        cachedInputTokens: 0,
        cacheCreationTokens: 0,
      },
    });

    const result = await extractMemoryEntries(
      {
        tenantId: TENANT,
        conversationId: "conv-1",
        messageId: "msg-1",
        actorId: ACTOR,
        body: "Remember the Thompson job address for Karen",
        agentReply: null,
        mode: "provider_dm",
        channel: "sms",
        perspective: "provider",
      },
      CTX,
    );

    expect(result.entriesWritten).toBe(1);
    expect(mockCreateMemory).toHaveBeenCalledWith({
      data: expect.objectContaining({
        bookingId: BOOKING,
        propertyKey: "123 Oak St",
        crewMemberId: CREW,
        content: "Same address as the Thompson job last spring",
      }),
    });
  });

  it("drops invalid bookingId / crewMemberId UUIDs", async () => {
    mockCallClaude.mockResolvedValue({
      content: JSON.stringify([
        {
          type: "customer_memory",
          customerIdentifier: null,
          content: "Gate on the side",
          category: "logistics",
          supersedes: null,
          bookingId: "not-a-uuid",
          propertyKey: "  45 Pine Ave  ",
          crewMemberId: "also-bad",
        },
      ]),
      toolUses: [],
      stopReason: "end_turn",
      usage: {
        inputTokens: 10,
        outputTokens: 20,
        cachedInputTokens: 0,
        cacheCreationTokens: 0,
      },
    });

    await extractMemoryEntries(
      {
        tenantId: TENANT,
        conversationId: "conv-1",
        messageId: "msg-2",
        actorId: ACTOR,
        body: "side gate",
        agentReply: null,
        mode: "provider_dm",
        channel: "sms",
        perspective: "provider",
      },
      CTX,
    );

    expect(mockCreateMemory).toHaveBeenCalledWith({
      data: expect.objectContaining({
        bookingId: null,
        crewMemberId: null,
        propertyKey: "45 Pine Ave",
      }),
    });
  });
});
