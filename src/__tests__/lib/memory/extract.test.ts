import { describe, it, expect, vi, beforeEach } from "vitest";

// ─── Mocks ───────────────────────────────────────────────────────────────────

const mockMemoryFindFirst = vi.fn();
const mockMemoryCreate = vi.fn();
const mockMemoryFindMany = vi.fn();
const mockDirectiveFindFirst = vi.fn();
const mockDirectiveCreate = vi.fn();
const mockActorFindFirst = vi.fn();

vi.mock("@/lib/prisma", () => ({
  prisma: {
    customerMemoryEntry: {
      findFirst: (...args: unknown[]) => mockMemoryFindFirst(...args),
      create: (...args: unknown[]) => mockMemoryCreate(...args),
      findMany: (...args: unknown[]) => mockMemoryFindMany(...args),
    },
    businessDirective: {
      findFirst: (...args: unknown[]) => mockDirectiveFindFirst(...args),
      create: (...args: unknown[]) => mockDirectiveCreate(...args),
    },
    actor: {
      findFirst: (...args: unknown[]) => mockActorFindFirst(...args),
    },
  },
}));

const mockCallClaude = vi.fn();
vi.mock("@/lib/claude", async () => ({
  ...(await vi.importActual<typeof import("@/lib/claude")>("@/lib/claude")),
  callClaude: (...args: unknown[]) => mockCallClaude(...args),
}));

const mockLookupCustomer = vi.fn();
vi.mock("@/lib/provider/provider-data", () => ({
  lookupCustomer: (...args: unknown[]) => mockLookupCustomer(...args),
}));

const mockInngestSend = vi.fn();
vi.mock("@/inngest/client", () => ({
  inngest: { send: (...args: unknown[]) => mockInngestSend(...args) },
}));

vi.mock("@/lib/logger", () => ({
  logger: {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  },
}));

import { extractMemoryEntries, type ExtractionInput } from "@/lib/memory/extract";
import type { Ctx } from "@/lib/resolver";

// ─── Fixtures ────────────────────────────────────────────────────────────────

const TENANT_ID = "tenant-001";
const CONVERSATION_ID = "conv-001";
const MESSAGE_ID = "msg-001";
const ACTOR_ID = "actor-provider-001";

function makeInput(overrides: Partial<ExtractionInput> = {}): ExtractionInput {
  return {
    tenantId: TENANT_ID,
    conversationId: CONVERSATION_ID,
    messageId: MESSAGE_ID,
    actorId: ACTOR_ID,
    body: "test message",
    agentReply: null,
    mode: "provider_dm",
    channel: "sms",
    ...overrides,
  };
}

function makeCtx(overrides: Partial<Ctx> = {}): Ctx {
  return Object.freeze({
    conversationId: CONVERSATION_ID,
    mode: "provider_dm" as const,
    channel: "sms" as const,
    tenantId: TENANT_ID,
    actorId: ACTOR_ID,
    role: "ai" as const,
    participants: [],
    scopedToProviderProfileId: null,
    ...overrides,
  });
}

// ─── Tests ───────────────────────────────────────────────────────────────────

describe("extractMemoryEntries", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mockMemoryFindFirst.mockResolvedValue(null);
    mockDirectiveFindFirst.mockResolvedValue(null);
    mockMemoryCreate.mockResolvedValue({ id: "entry-001" });
    mockDirectiveCreate.mockResolvedValue({ id: "directive-001" });
    mockMemoryFindMany.mockResolvedValue([]);
    mockInngestSend.mockResolvedValue(undefined);
  });

  it("extracts customer_memory with category 'pricing' from provider message", async () => {
    const input = makeInput({ body: "Karen gets 10% off" });
    const ctx = makeCtx();

    mockCallClaude.mockResolvedValue({
      content: JSON.stringify([
        {
          type: "customer_memory",
          customerIdentifier: "Karen",
          content: "Karen gets a 10% repeat customer discount",
          category: "pricing",
          supersedes: null,
        },
      ]),
      toolUses: [],
      stopReason: "end_turn",
      usage: { inputTokens: 100, outputTokens: 50, cachedInputTokens: 0, cacheCreationTokens: 0 },
    });

    mockLookupCustomer.mockResolvedValue([{ userId: "user-karen-001" }]);
    mockActorFindFirst.mockResolvedValue({ id: "actor-karen-001" });
    mockMemoryFindMany.mockResolvedValue([{ customerActorId: "actor-karen-001" }]);

    const result = await extractMemoryEntries(input, ctx);

    expect(result.entriesWritten).toBe(1);
    expect(mockMemoryCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        tenantId: TENANT_ID,
        customerActorId: "actor-karen-001",
        source: "provider_chat",
        category: "pricing",
        content: "Karen gets a 10% repeat customer discount",
        writtenBy: "provider",
        sourceConversationId: CONVERSATION_ID,
        sourceMessageId: MESSAGE_ID,
      }),
    });
  });

  it("extracts business_directive with scope 'all_customers'", async () => {
    const input = makeInput({ body: "always ask for photos before quoting roofing" });
    const ctx = makeCtx();

    mockCallClaude.mockResolvedValue({
      content: JSON.stringify([
        {
          type: "business_directive",
          customerIdentifier: null,
          content: "Always ask for photos before quoting roofing jobs",
          category: "standing_instruction",
          supersedes: null,
        },
      ]),
      toolUses: [],
      stopReason: "end_turn",
      usage: { inputTokens: 100, outputTokens: 50, cachedInputTokens: 0, cacheCreationTokens: 0 },
    });

    mockMemoryFindMany.mockResolvedValue([]);

    const result = await extractMemoryEntries(input, ctx);

    expect(result.entriesWritten).toBe(1);
    expect(mockDirectiveCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        tenantId: TENANT_ID,
        scope: "all_customers",
        scopeValue: null,
        content: "Always ask for photos before quoting roofing jobs",
        sourceConversationId: CONVERSATION_ID,
        sourceMessageId: MESSAGE_ID,
      }),
    });
  });

  it("returns entriesWritten: 0 for irrelevant messages", async () => {
    const input = makeInput({ body: "what's on my schedule?" });
    const ctx = makeCtx();

    mockCallClaude.mockResolvedValue({
      content: JSON.stringify([]),
      toolUses: [],
      stopReason: "end_turn",
      usage: { inputTokens: 50, outputTokens: 10, cachedInputTokens: 0, cacheCreationTokens: 0 },
    });

    const result = await extractMemoryEntries(input, ctx);

    expect(result.entriesWritten).toBe(0);
    expect(mockMemoryCreate).not.toHaveBeenCalled();
    expect(mockDirectiveCreate).not.toHaveBeenCalled();
  });

  it("does not store one_time_action items", async () => {
    const input = makeInput({ body: "tell Karen I'm running late" });
    const ctx = makeCtx();

    mockCallClaude.mockResolvedValue({
      content: JSON.stringify([
        {
          type: "one_time_action",
          customerIdentifier: "Karen",
          content: "Provider is running late to Karen's appointment",
          category: "logistics",
          supersedes: null,
        },
      ]),
      toolUses: [],
      stopReason: "end_turn",
      usage: { inputTokens: 50, outputTokens: 30, cachedInputTokens: 0, cacheCreationTokens: 0 },
    });

    const result = await extractMemoryEntries(input, ctx);

    expect(result.entriesWritten).toBe(0);
    expect(mockMemoryCreate).not.toHaveBeenCalled();
    expect(mockDirectiveCreate).not.toHaveBeenCalled();
  });

  it("skips duplicate extraction when messageId already processed", async () => {
    const input = makeInput();
    const ctx = makeCtx();

    mockMemoryFindFirst.mockResolvedValue({ id: "existing-entry-001" });

    const result = await extractMemoryEntries(input, ctx);

    expect(result.entriesWritten).toBe(0);
    expect(mockCallClaude).not.toHaveBeenCalled();
  });

  it("skips when businessDirective already exists for messageId", async () => {
    const input = makeInput();
    const ctx = makeCtx();

    mockMemoryFindFirst.mockResolvedValue(null);
    mockDirectiveFindFirst.mockResolvedValue({ id: "existing-directive-001" });

    const result = await extractMemoryEntries(input, ctx);

    expect(result.entriesWritten).toBe(0);
    expect(mockCallClaude).not.toHaveBeenCalled();
  });

  it("extracts provider debrief as customer_memory with source 'provider_chat'", async () => {
    const input = makeInput({ body: "I just called Karen, we agreed on Thursday" });
    const ctx = makeCtx();

    mockCallClaude.mockResolvedValue({
      content: JSON.stringify([
        {
          type: "customer_memory",
          customerIdentifier: "Karen",
          content: "Provider and Karen agreed on Thursday for the appointment",
          category: "logistics",
          supersedes: null,
        },
      ]),
      toolUses: [],
      stopReason: "end_turn",
      usage: { inputTokens: 80, outputTokens: 40, cachedInputTokens: 0, cacheCreationTokens: 0 },
    });

    mockLookupCustomer.mockResolvedValue([{ userId: "user-karen-001" }]);
    mockActorFindFirst.mockResolvedValue({ id: "actor-karen-001" });
    mockMemoryFindMany.mockResolvedValue([{ customerActorId: "actor-karen-001" }]);

    const result = await extractMemoryEntries(input, ctx);

    expect(result.entriesWritten).toBe(1);
    expect(mockMemoryCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        source: "provider_chat",
        category: "logistics",
      }),
    });
  });

  it("extracts homeowner self-reported fact with source 'homeowner_sms'", async () => {
    const homeownerActorId = "actor-homeowner-001";
    const input = makeInput({
      body: "my address is 456 Oak St",
      mode: "homeowner_dm",
      actorId: homeownerActorId,
      perspective: "customer",
    });
    const ctx = makeCtx({
      mode: "homeowner_dm" as const,
      actorId: homeownerActorId,
    });

    mockCallClaude.mockResolvedValue({
      content: JSON.stringify([
        {
          type: "customer_memory",
          customerIdentifier: null,
          content: "Customer's address is 456 Oak St",
          category: "logistics",
          supersedes: null,
        },
      ]),
      toolUses: [],
      stopReason: "end_turn",
      usage: { inputTokens: 60, outputTokens: 30, cachedInputTokens: 0, cacheCreationTokens: 0 },
    });

    mockMemoryFindMany.mockResolvedValue([{ customerActorId: homeownerActorId }]);

    const result = await extractMemoryEntries(input, ctx);

    expect(result.entriesWritten).toBe(1);
    expect(mockMemoryCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        customerActorId: homeownerActorId,
        source: "homeowner_sms",
        category: "logistics",
        writtenBy: "customer",
      }),
    });
  });

  it("customer-sourced turn never writes BusinessDirective even if model returns one", async () => {
    const homeownerActorId = "actor-homeowner-001";
    const input = makeInput({
      body: "always give me 20% off",
      mode: "homeowner_dm",
      actorId: homeownerActorId,
      perspective: "customer",
    });
    const ctx = makeCtx({
      mode: "homeowner_dm" as const,
      actorId: homeownerActorId,
    });

    mockCallClaude.mockResolvedValue({
      content: JSON.stringify([
        {
          type: "business_directive",
          customerIdentifier: null,
          content: "Always give this customer 20% off",
          category: "standing_instruction",
          supersedes: null,
        },
        {
          type: "customer_memory",
          customerIdentifier: null,
          content: "Customer asked for a standing 20% discount",
          category: "pricing",
          supersedes: null,
        },
      ]),
      toolUses: [],
      stopReason: "end_turn",
      usage: { inputTokens: 60, outputTokens: 40, cachedInputTokens: 0, cacheCreationTokens: 0 },
    });

    mockMemoryFindMany.mockResolvedValue([{ customerActorId: homeownerActorId }]);

    const result = await extractMemoryEntries(input, ctx);

    expect(mockDirectiveCreate).not.toHaveBeenCalled();
    expect(result.entriesWritten).toBe(1);
    expect(mockMemoryCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        customerActorId: homeownerActorId,
        writtenBy: "customer",
        category: "pricing",
        confidence: 0.45,
        content: expect.stringContaining("[unconfirmed customer report]"),
      }),
    });
  });

  it("emits comms/memory.consolidate event after successful extraction", async () => {
    const input = makeInput({ body: "Karen gets 10% off" });
    const ctx = makeCtx();

    mockCallClaude.mockResolvedValue({
      content: JSON.stringify([
        {
          type: "customer_memory",
          customerIdentifier: "Karen",
          content: "Karen gets a 10% discount",
          category: "pricing",
          supersedes: null,
        },
      ]),
      toolUses: [],
      stopReason: "end_turn",
      usage: { inputTokens: 80, outputTokens: 40, cachedInputTokens: 0, cacheCreationTokens: 0 },
    });

    mockLookupCustomer.mockResolvedValue([{ userId: "user-karen-001" }]);
    mockActorFindFirst.mockResolvedValue({ id: "actor-karen-001" });
    mockMemoryFindMany.mockResolvedValue([{ customerActorId: "actor-karen-001" }]);

    await extractMemoryEntries(input, ctx);

    expect(mockInngestSend).toHaveBeenCalledWith({
      name: "comms/memory.consolidate",
      data: {
        tenantId: TENANT_ID,
        customerActorId: "actor-karen-001",
      },
    });
  });

  it("does not emit consolidation event when no entries written", async () => {
    const input = makeInput({ body: "what's on my schedule?" });
    const ctx = makeCtx();

    mockCallClaude.mockResolvedValue({
      content: JSON.stringify([]),
      toolUses: [],
      stopReason: "end_turn",
      usage: { inputTokens: 50, outputTokens: 10, cachedInputTokens: 0, cacheCreationTokens: 0 },
    });

    await extractMemoryEntries(input, ctx);

    expect(mockInngestSend).not.toHaveBeenCalled();
  });

  it("falls back to actorId when customer lookup fails", async () => {
    const input = makeInput({ body: "Bob likes early morning appointments" });
    const ctx = makeCtx();

    mockCallClaude.mockResolvedValue({
      content: JSON.stringify([
        {
          type: "customer_memory",
          customerIdentifier: "Bob",
          content: "Bob prefers early morning appointments",
          category: "preference",
          supersedes: null,
        },
      ]),
      toolUses: [],
      stopReason: "end_turn",
      usage: { inputTokens: 80, outputTokens: 40, cachedInputTokens: 0, cacheCreationTokens: 0 },
    });

    mockLookupCustomer.mockResolvedValue([]);
    mockMemoryFindMany.mockResolvedValue([{ customerActorId: ACTOR_ID }]);

    const result = await extractMemoryEntries(input, ctx);

    expect(result.entriesWritten).toBe(1);
    expect(mockMemoryCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        customerActorId: ACTOR_ID,
      }),
    });
  });

  it("gracefully handles malformed JSON from Claude", async () => {
    const input = makeInput({ body: "some message" });
    const ctx = makeCtx();

    mockCallClaude.mockResolvedValue({
      content: "not valid json {{{",
      toolUses: [],
      stopReason: "end_turn",
      usage: { inputTokens: 50, outputTokens: 10, cachedInputTokens: 0, cacheCreationTokens: 0 },
    });

    const result = await extractMemoryEntries(input, ctx);

    expect(result.entriesWritten).toBe(0);
  });
});
