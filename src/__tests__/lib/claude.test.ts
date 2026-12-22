import { describe, it, expect, vi, beforeEach } from "vitest";

// vi.hoisted ensures these are available inside the hoisted vi.mock factories.
const mockMessagesCreate = vi.hoisted(() => vi.fn());
const mockUsageLedgerCreate = vi.hoisted(() => vi.fn().mockResolvedValue({}));

vi.mock("@anthropic-ai/sdk", () => ({
  default: vi.fn().mockImplementation(() => ({
    messages: { create: mockMessagesCreate },
  })),
  APIError: class APIError extends Error {
    status: number;
    constructor(status: number, message: string) {
      super(message);
      this.status = status;
      this.name = "APIError";
    }
  },
}));

vi.mock("@/lib/prisma", () => ({
  prisma: { usageLedger: { create: mockUsageLedgerCreate } },
}));

vi.mock("@/lib/env", () => ({
  env: { ANTHROPIC_API_KEY: "sk-ant-test-key-1234567890", NODE_ENV: "test" },
}));

const mockLoggerWarn = vi.hoisted(() => vi.fn());

vi.mock("@/lib/logger", () => ({
  logger: { warn: mockLoggerWarn, info: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import { callClaude, computeCostMicros, CLAUDE_HAIKU, CLAUDE_OPUS, CLAUDE_SONNET } from "@/lib/claude";

const CTX = Object.freeze({
  conversationId: "conv-1",
  mode: "homeowner_dm" as const,
  channel: "sms" as const,
  tenantId: "tenant-1",
  actorId: "actor-1",
  role: "homeowner" as const,
  participants: Object.freeze([]),
  scopedToProviderProfileId: null,
});

function anthropicResponse(
  text: string,
  usage: { input_tokens: number; output_tokens: number; cache_read_input_tokens?: number; cache_creation_input_tokens?: number } = { input_tokens: 100, output_tokens: 50 },
) {
  return {
    content: [{ type: "text", text }],
    stop_reason: "end_turn",
    usage,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mockUsageLedgerCreate.mockResolvedValue({});
});

// ─── computeCostMicros ────────────────────────────────────────────────────────

describe("computeCostMicros", () => {
  it("calculates haiku 5.5 cost: 1000 input + 500 output = 350 micros", () => {
    expect(CLAUDE_HAIKU).toBe("claude-haiku-5-5");
    // 1000 * 0.10 + 500 * 0.50
    expect(computeCostMicros(CLAUDE_HAIKU, {
      inputTokens: 1000, outputTokens: 500, cachedInputTokens: 0, cacheCreationTokens: 0,
    })).toBe(350);
  });

  it("prices haiku 5.5 cache writes at the 5-minute rate", () => {
    // input_tokens excludes cache tokens: fresh=0 + write=8000 * 0.125 +
    // output=100 * 0.50 = 1000 + 50
    expect(computeCostMicros(CLAUDE_HAIKU, {
      inputTokens: 0, outputTokens: 100, cachedInputTokens: 0, cacheCreationTokens: 8000,
    })).toBe(1050);
  });

  it("bills a whole haiku 5.5 request at long-context rates once the prompt passes 100k", () => {
    // 100k + 1 prompt tokens: 100001 * 0.50 + 1000 * 2.50
    expect(computeCostMicros(CLAUDE_HAIKU, {
      inputTokens: 100_001, outputTokens: 1000, cachedInputTokens: 0, cacheCreationTokens: 0,
    })).toBe(52501);
    // Exactly 100k stays on the base tier: 100000 * 0.10 + 1000 * 0.50
    expect(computeCostMicros(CLAUDE_HAIKU, {
      inputTokens: 100_000, outputTokens: 1000, cachedInputTokens: 0, cacheCreationTokens: 0,
    })).toBe(10500);
  });

  it("still prices legacy haiku 4.5 ledger rows", () => {
    // 1000 * 1.0 + 500 * 5.0
    expect(computeCostMicros("claude-haiku-4-5", {
      inputTokens: 1000, outputTokens: 500, cachedInputTokens: 0, cacheCreationTokens: 0,
    })).toBe(3500);
  });

  it("calculates sonnet 5.5 cost: 1000 input + 200 output = 4000 micros", () => {
    expect(CLAUDE_SONNET).toBe("claude-sonnet-5-5");
    expect(computeCostMicros(CLAUDE_SONNET, {
      inputTokens: 1000, outputTokens: 200, cachedInputTokens: 0, cacheCreationTokens: 0,
    })).toBe(4000);
    // Cache reads are $0.10 on 5.5: 1000 * 0.10
    expect(computeCostMicros(CLAUDE_SONNET, {
      inputTokens: 0, outputTokens: 0, cachedInputTokens: 1000, cacheCreationTokens: 0,
    })).toBe(100);
  });

  it("still prices sonnet 5 ledger rows at its published rates", () => {
    // 1000 * 2 + 1000 * 0.20 + 1000 * 2.50 + 200 * 10
    expect(computeCostMicros("claude-sonnet-5", {
      inputTokens: 1000, outputTokens: 200, cachedInputTokens: 1000, cacheCreationTokens: 1000,
    })).toBe(6700);
  });

  it("calculates opus 5.5 cost: 1000 input + 200 output = 8000 micros", () => {
    expect(CLAUDE_OPUS).toBe("claude-opus-5-5");
    expect(computeCostMicros(CLAUDE_OPUS, {
      inputTokens: 1000, outputTokens: 200, cachedInputTokens: 0, cacheCreationTokens: 0,
    })).toBe(8000);
  });

  it("still prices legacy opus 4.6 ledger rows", () => {
    expect(computeCostMicros("claude-opus-4-6", {
      inputTokens: 1000, outputTokens: 200, cachedInputTokens: 0, cacheCreationTokens: 0,
    })).toBe(30000);
  });

  it("applies cheaper cache read rate for cached tokens", () => {
    // fresh=200 * 0.10 + cached=800 * 0.01 + output=100 * 0.50 = 20 + 8 + 50 = 78
    expect(computeCostMicros(CLAUDE_HAIKU, {
      inputTokens: 200, outputTokens: 100, cachedInputTokens: 800, cacheCreationTokens: 0,
    })).toBe(78);
  });

  it("returns 0 for unknown model", () => {
    expect(computeCostMicros("claude-unknown-99", {
      inputTokens: 1000, outputTokens: 500, cachedInputTokens: 0, cacheCreationTokens: 0,
    })).toBe(0);
  });
});

// ─── callClaude ───────────────────────────────────────────────────────────────

describe("callClaude", () => {
  it("happy path: returns content and writes UsageLedger with correct tokens", async () => {
    mockMessagesCreate.mockResolvedValueOnce(
      anthropicResponse("Here is my answer.", {
        input_tokens: 100, output_tokens: 50, cache_read_input_tokens: 200,
      }),
    );

    const result = await callClaude({
      model: CLAUDE_HAIKU,
      system: "You are helpful.",
      messages: [{ role: "user", content: "Hello" }],
      ctx: CTX,
      purpose: "main_agent",
    });

    expect(result.content).toBe("Here is my answer.");
    expect(result.stopReason).toBe("end_turn");
    expect(result.usage.inputTokens).toBe(100);
    expect(result.usage.cachedInputTokens).toBe(200);

    expect(mockUsageLedgerCreate).toHaveBeenCalledOnce();
    const data = mockUsageLedgerCreate.mock.calls[0]![0].data;
    expect(data.tenantId).toBe("tenant-1");
    expect(data.inputTokens).toBe(BigInt(100));
    expect(data.cachedInputTokens).toBe(BigInt(200));
    expect(Number(data.costMicroDollars)).toBeGreaterThan(0);
  });

  it("cache hit: cachedInputTokens > 0 flows into the ledger row", async () => {
    mockMessagesCreate.mockResolvedValueOnce(
      anthropicResponse("Turn 2 reply.", {
        input_tokens: 500, output_tokens: 80, cache_read_input_tokens: 450,
      }),
    );

    const result = await callClaude({
      model: CLAUDE_HAIKU,
      system: "sys",
      messages: [{ role: "user", content: "turn 2" }],
      ctx: CTX,
      purpose: "main_agent",
    });

    expect(result.usage.cachedInputTokens).toBe(450);
    const data = mockUsageLedgerCreate.mock.calls[0]![0].data;
    expect(data.cachedInputTokens).toBe(BigInt(450));
  });

  it("UsageLedger write failure does not block the Claude result", async () => {
    mockUsageLedgerCreate.mockRejectedValueOnce(new Error("DB unavailable"));
    mockMessagesCreate.mockResolvedValueOnce(anthropicResponse("Still works."));

    const result = await callClaude({
      model: CLAUDE_HAIKU,
      system: "sys",
      messages: [{ role: "user", content: "hi" }],
      ctx: CTX,
      purpose: "main_agent",
    });

    expect(result.content).toBe("Still works.");
  });

  it("tool_use stop: populates toolUses, content is null", async () => {
    mockMessagesCreate.mockResolvedValueOnce({
      content: [
        { type: "tool_use", id: "tu_1", name: "find_local_pros", input: { zip: "30301", category: "plumbing" } },
      ],
      stop_reason: "tool_use",
      usage: { input_tokens: 80, output_tokens: 30 },
    });

    const result = await callClaude({
      model: CLAUDE_HAIKU,
      system: "sys",
      messages: [{ role: "user", content: "find a plumber" }],
      ctx: CTX,
      purpose: "main_agent",
    });

    expect(result.toolUses).toHaveLength(1);
    expect(result.toolUses[0]!.name).toBe("find_local_pros");
    expect((result.toolUses[0]!.input as { zip: string }).zip).toBe("30301");
    expect(result.stopReason).toBe("tool_use");
    expect(result.content).toBeNull();
  });

  it("sends the lowest thinking setting by default per model, and none on Opus", async () => {
    for (const model of [CLAUDE_SONNET, CLAUDE_HAIKU]) {
      mockMessagesCreate.mockResolvedValueOnce(anthropicResponse("ok"));
      await callClaude({
        model,
        system: "sys",
        messages: [{ role: "user", content: "hi" }],
        ctx: CTX,
        purpose: "classifier",
      });
    }
    // Sonnet 5.5 400s on "disabled"; between_tools is its off switch.
    expect(mockMessagesCreate.mock.calls[0]![0].thinking).toEqual({ type: "between_tools" });
    expect(mockMessagesCreate.mock.calls[1]![0].thinking).toEqual({ type: "disabled" });

    // Opus 5.5 always thinks and 400s on "disabled".
    mockMessagesCreate.mockResolvedValueOnce(anthropicResponse("ok"));
    await callClaude({
      model: CLAUDE_OPUS,
      system: "sys",
      messages: [{ role: "user", content: "hi" }],
      ctx: CTX,
      purpose: "classifier",
    });
    expect(mockMessagesCreate.mock.calls[2]![0]).not.toHaveProperty("thinking");
  });

  it("passes adaptive through on Sonnet 5.5", async () => {
    mockMessagesCreate.mockResolvedValueOnce(anthropicResponse("ok"));
    await callClaude({
      model: CLAUDE_SONNET,
      system: "sys",
      messages: [{ role: "user", content: "hi" }],
      ctx: CTX,
      purpose: "main_agent",
      thinking: "adaptive",
    });
    expect(mockMessagesCreate.mock.calls[0]![0].thinking).toEqual({ type: "adaptive" });
  });

  it("runs every Sonnet 5.5 call at medium effort, and leaves effort off elsewhere", async () => {
    for (const model of [CLAUDE_SONNET, CLAUDE_HAIKU, CLAUDE_OPUS]) {
      mockMessagesCreate.mockResolvedValueOnce(anthropicResponse("ok"));
      await callClaude({
        model,
        system: "sys",
        messages: [{ role: "user", content: "hi" }],
        ctx: CTX,
        purpose: "main_agent",
      });
    }
    expect(mockMessagesCreate.mock.calls[0]![0].output_config).toEqual({ effort: "medium" });
    expect(mockMessagesCreate.mock.calls[1]![0]).not.toHaveProperty("output_config");
    expect(mockMessagesCreate.mock.calls[2]![0]).not.toHaveProperty("output_config");
  });

  it("sends a forced tool call to Sonnet 5.5 as auto, and asks once more if it skips the tool", async () => {
    const tool = { name: "record", description: "d", input_schema: { type: "object" as const } };
    const skipped = anthropicResponse("Here are the items.");
    mockMessagesCreate
      .mockResolvedValueOnce(skipped)
      .mockResolvedValueOnce({
        ...anthropicResponse(""),
        content: [{ type: "tool_use", id: "tu_1", name: "record", input: { a: 1 } }],
        stop_reason: "tool_use",
      });
    const result = await callClaude({
      model: CLAUDE_SONNET,
      system: "sys",
      messages: [{ role: "user", content: "extract" }],
      tools: [tool],
      toolChoice: { type: "tool", name: "record" },
      ctx: CTX,
      purpose: "tool_arg_gen",
    });
    expect(mockMessagesCreate).toHaveBeenCalledTimes(2);
    expect(mockMessagesCreate.mock.calls[0]![0].tool_choice).toEqual({ type: "auto" });
    const retry = mockMessagesCreate.mock.calls[1]![0];
    expect(retry.tool_choice).toEqual({ type: "auto" });
    expect(retry.output_config).toEqual({ effort: "medium" });
    // Append-only: the first reply is replayed as returned, then the ask.
    expect(retry.messages).toEqual([
      { role: "user", content: "extract" },
      { role: "assistant", content: skipped.content },
      { role: "user", content: "Call the record tool now with your answer." },
    ]);
    expect(result.toolUses).toEqual([{ id: "tu_1", name: "record", input: { a: 1 } }]);
  });

  it("keeps forced tool_choice on models that support it", async () => {
    mockMessagesCreate.mockResolvedValueOnce(anthropicResponse("ok"));
    await callClaude({
      model: CLAUDE_HAIKU,
      system: "sys",
      messages: [{ role: "user", content: "x" }],
      tools: [{ name: "record", description: "d", input_schema: { type: "object" } }],
      toolChoice: { type: "tool", name: "record" },
      ctx: CTX,
      purpose: "classifier",
    });
    expect(mockMessagesCreate).toHaveBeenCalledTimes(1);
    expect(mockMessagesCreate.mock.calls[0]![0].tool_choice).toEqual({
      type: "tool",
      name: "record",
    });
  });

  it("sends auto, not a forced tool, to Opus 5.5 (it always thinks)", async () => {
    mockMessagesCreate.mockResolvedValueOnce(anthropicResponse("ok"));
    mockMessagesCreate.mockResolvedValueOnce(anthropicResponse("ok"));
    await callClaude({
      model: CLAUDE_OPUS,
      system: "sys",
      messages: [{ role: "user", content: "x" }],
      tools: [{ name: "record", description: "d", input_schema: { type: "object" } }],
      toolChoice: { type: "tool", name: "record" },
      ctx: CTX,
      purpose: "classifier",
    });
    expect(mockMessagesCreate.mock.calls[0]![0].tool_choice).toEqual({ type: "auto" });
  });

  it("never sends sampling params or effort to Haiku 5.5", async () => {
    mockMessagesCreate.mockResolvedValueOnce(anthropicResponse("ok"));
    await callClaude({
      model: CLAUDE_HAIKU,
      system: "sys",
      messages: [{ role: "user", content: "hi" }],
      ctx: CTX,
      purpose: "classifier",
    });
    const args = mockMessagesCreate.mock.calls[0]![0];
    expect(args).not.toHaveProperty("temperature");
    expect(args).not.toHaveProperty("top_p");
    expect(args).not.toHaveProperty("top_k");
    expect(args).not.toHaveProperty("output_config");
  });

  it("sends adaptive thinking on Haiku when requested", async () => {
    mockMessagesCreate.mockResolvedValueOnce(anthropicResponse("ok"));
    await callClaude({
      model: CLAUDE_HAIKU,
      system: "sys",
      messages: [{ role: "user", content: "hi" }],
      ctx: CTX,
      purpose: "main_agent",
      thinking: "adaptive",
    });
    expect(mockMessagesCreate.mock.calls[0]![0].thinking).toEqual({ type: "adaptive" });
  });

  it("skips thinking blocks when reading text and tool uses", async () => {
    mockMessagesCreate.mockResolvedValueOnce({
      content: [
        { type: "thinking", thinking: "", signature: "sig_1" },
        { type: "redacted_thinking", data: "opaque" },
        { type: "text", text: "{\"ok\":true}" },
      ],
      stop_reason: "end_turn",
      usage: { input_tokens: 20, output_tokens: 40 },
    });

    const result = await callClaude({
      model: CLAUDE_HAIKU,
      system: "sys",
      messages: [{ role: "user", content: "classify" }],
      ctx: CTX,
      purpose: "classifier",
      thinking: "adaptive",
    });

    expect(result.content).toBe("{\"ok\":true}");
    expect(result.toolUses).toEqual([]);
    expect(result.rawAssistantContent).toHaveLength(3);
  });

  it("logs refusal and max_tokens stops", async () => {
    mockMessagesCreate.mockResolvedValueOnce({
      content: [],
      stop_reason: "refusal",
      usage: { input_tokens: 20, output_tokens: 0 },
    });
    const result = await callClaude({
      model: CLAUDE_HAIKU,
      system: "sys",
      messages: [{ role: "user", content: "hi" }],
      ctx: CTX,
      purpose: "classifier",
    });
    expect(result.content).toBeNull();
    expect(result.stopReason).toBe("refusal");
    expect(mockLoggerWarn).toHaveBeenCalledWith(
      "claude.incomplete_stop",
      expect.objectContaining({ model: CLAUDE_HAIKU, stopReason: "refusal" }),
    );
  });

  it("sends adaptive thinking on Sonnet when requested", async () => {
    mockMessagesCreate.mockResolvedValueOnce(anthropicResponse("ok"));
    await callClaude({
      model: CLAUDE_SONNET,
      system: "sys",
      messages: [{ role: "user", content: "hi" }],
      ctx: CTX,
      purpose: "main_agent",
      thinking: "adaptive",
    });
    expect(mockMessagesCreate.mock.calls[0]![0].thinking).toEqual({ type: "adaptive" });
  });

  it("returns rawAssistantContent with all blocks in original order", async () => {
    mockMessagesCreate.mockResolvedValueOnce({
      content: [
        { type: "thinking", thinking: "Let me check the schedule.", signature: "sig_abc" },
        { type: "tool_use", id: "tu_1", name: "get_today_schedule", input: {} },
      ],
      stop_reason: "tool_use",
      usage: { input_tokens: 80, output_tokens: 60 },
    });

    const result = await callClaude({
      model: CLAUDE_SONNET,
      system: "sys",
      messages: [{ role: "user", content: "what's on today?" }],
      ctx: CTX,
      purpose: "main_agent",
      thinking: "adaptive",
    });

    expect(result.rawAssistantContent).toHaveLength(2);
    expect(result.rawAssistantContent[0]).toMatchObject({ type: "thinking", signature: "sig_abc" });
    expect(result.rawAssistantContent[1]).toMatchObject({ type: "tool_use", id: "tu_1" });
  });

  it("system prompt is passed with cache_control breakpoint", async () => {
    mockMessagesCreate.mockResolvedValueOnce(anthropicResponse("ok"));

    await callClaude({
      model: CLAUDE_HAIKU,
      system: "My system prompt.",
      messages: [{ role: "user", content: "hi" }],
      ctx: CTX,
      purpose: "main_agent",
    });

    const callArgs = mockMessagesCreate.mock.calls[0]![0];
    const systemBlocks = callArgs.system as Array<{ type: string; text: string; cache_control?: { type: string } }>;
    expect(systemBlocks[0]!.text).toBe("My system prompt.");
    expect(systemBlocks[0]!.cache_control?.type).toBe("ephemeral");
  });
});
