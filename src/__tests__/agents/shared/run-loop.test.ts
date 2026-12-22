import { describe, it, expect, vi, beforeEach } from "vitest";
import { z } from "zod";

const mockCallClaude = vi.hoisted(() => vi.fn());

vi.mock("@/lib/claude", async () => ({
  ...(await vi.importActual<typeof import("@/lib/claude")>("@/lib/claude")),
  callClaude: mockCallClaude,
  CLAUDE_MAIN_AGENT: "claude-sonnet-4-6",
  isMissingToolUseIdError: (err: unknown) =>
    err instanceof Error && /tool_use\.id/i.test(err.message),
}));
// The real claude module is spread in for its constants; stub its ledger
// client so the Prisma engine never loads.
vi.mock("@/lib/prisma", () => ({ prisma: {} }));

vi.mock("@/lib/context", () => ({
  requireCtx: vi.fn(),
  ctxStore: {
    run: vi.fn().mockImplementation((_ctx: unknown, fn: () => unknown) => fn()),
  },
}));

vi.mock("@/lib/logger", () => ({
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn() },
}));

// Avoid pulling in the real capability catalog (which chains into
// provider-preferences -> prisma): run-loop only needs the formatted string.
vi.mock("@/lib/settings/tool-policy", () => ({
  disabledToolMessage: (name: string) => `disabled: ${name}`,
}));

const mockTrackServerEvent = vi.hoisted(() => vi.fn());

vi.mock("@/lib/posthog/track", () => ({
  trackServerEvent: (...args: unknown[]) => mockTrackServerEvent(...args),
}));

import { runAgentLoop } from "@/agents/shared/run-loop";
import type { AkTool } from "@/agents/shared/tools-adapter";
import { VILLAGE_HOUSE_TENANT_ID } from "@/lib/constants";
import { CLAUDE_HAIKU } from "@/lib/claude";

const CTX = Object.freeze({
  conversationId: "conv-1",
  mode: "provider_dm" as const,
  channel: "sms" as const,
  tenantId: "tenant-1",
  actorId: "actor-1",
  role: "provider" as const,
  participants: Object.freeze([]),
  scopedToProviderProfileId: null,
});

function endTurnAfterToolUse(toolName: string, input: unknown) {
  mockCallClaude
    .mockResolvedValueOnce({
      content: null,
      toolUses: [{ id: "tu_1", name: toolName, input }],
      stopReason: "tool_use",
      usage: { inputTokens: 100, outputTokens: 10, cachedInputTokens: 0, cacheCreationTokens: 0 },
    })
    .mockResolvedValueOnce({
      content: "done",
      toolUses: [],
      stopReason: "end_turn",
      usage: { inputTokens: 100, outputTokens: 10, cachedInputTokens: 0, cacheCreationTokens: 0 },
    });
}

beforeEach(() => {
  vi.clearAllMocks();
  mockTrackServerEvent.mockResolvedValue(undefined);
});

describe("runAgentLoop: thinking and escalate", () => {
  it("defaults thinking to disabled", async () => {
    mockCallClaude.mockResolvedValueOnce({
      content: "hi",
      toolUses: [],
      stopReason: "end_turn",
      usage: { inputTokens: 10, outputTokens: 4, cachedInputTokens: 0, cacheCreationTokens: 0 },
    });

    await runAgentLoop({
      ctx: CTX,
      system: "static",
      tools: [],
      body: "hello",
      history: [],
      agentName: "test_agent",
    });

    expect(mockCallClaude.mock.calls[0]![0].thinking).toBe("disabled");
  });

  it("retries the iteration on Sonnet when Haiku proposes a calendar or payment write", async () => {
    const handler = vi.fn().mockResolvedValue("ok");
    const tool = { name: "record_payment", handler } as unknown as AkTool;

    mockCallClaude
      .mockResolvedValueOnce({
        content: null,
        toolUses: [{ id: "tu_h", name: "record_payment", input: { amountCents: 4500 } }],
        stopReason: "tool_use",
        usage: { inputTokens: 40, outputTokens: 8, cachedInputTokens: 0, cacheCreationTokens: 0 },
      })
      .mockResolvedValueOnce({
        content: null,
        toolUses: [{ id: "tu_s", name: "record_payment", input: { amountCents: 4500 } }],
        stopReason: "tool_use",
        usage: { inputTokens: 50, outputTokens: 10, cachedInputTokens: 0, cacheCreationTokens: 0 },
      })
      .mockResolvedValueOnce({
        content: "recorded",
        toolUses: [],
        stopReason: "end_turn",
        usage: { inputTokens: 40, outputTokens: 6, cachedInputTokens: 0, cacheCreationTokens: 0 },
      });

    const result = await runAgentLoop({
      ctx: CTX,
      system: "static",
      tools: [tool],
      body: "they paid 45",
      history: [],
      model: CLAUDE_HAIKU,
      agentName: "test_agent",
    });

    expect(mockCallClaude.mock.calls[1]![0].model).toBe("claude-sonnet-4-6");
    // Stays on Sonnet after escalating: later iterations replay its signed
    // thinking blocks, which Haiku didn't write.
    expect(mockCallClaude.mock.calls[2]![0].model).toBe("claude-sonnet-4-6");
    expect(handler).toHaveBeenCalledTimes(1);
    expect(result.text).toBe("recorded");
  });

  it("does not escalate talk tools like respond_to_quote", async () => {
    const handler = vi.fn().mockResolvedValue("ok");
    const tool = { name: "respond_to_quote", handler } as unknown as AkTool;
    endTurnAfterToolUse("respond_to_quote", { decision: "accepted" });

    await runAgentLoop({
      ctx: CTX,
      system: "static",
      tools: [tool],
      body: "yes please",
      history: [],
      model: CLAUDE_HAIKU,
      agentName: "test_agent",
    });

    expect(mockCallClaude).toHaveBeenCalledTimes(2);
    expect(mockCallClaude.mock.calls[0]![0].model).toBe(CLAUDE_HAIKU);
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it("retries the iteration on Sonnet when Haiku proposes a write tool", async () => {
    const handler = vi.fn().mockResolvedValue("ok");
    const tool = { name: "mark_job_status", handler } as unknown as AkTool;

    mockCallClaude
      .mockResolvedValueOnce({
        content: null,
        toolUses: [{ id: "tu_h", name: "mark_job_status", input: { transition: "on_my_way" } }],
        stopReason: "tool_use",
        usage: { inputTokens: 40, outputTokens: 8, cachedInputTokens: 0, cacheCreationTokens: 0 },
      })
      .mockResolvedValueOnce({
        content: null,
        toolUses: [{ id: "tu_s", name: "mark_job_status", input: { transition: "on_my_way" } }],
        stopReason: "tool_use",
        usage: { inputTokens: 50, outputTokens: 10, cachedInputTokens: 0, cacheCreationTokens: 0 },
      })
      .mockResolvedValueOnce({
        content: "marked",
        toolUses: [],
        stopReason: "end_turn",
        usage: { inputTokens: 40, outputTokens: 6, cachedInputTokens: 0, cacheCreationTokens: 0 },
      });

    const result = await runAgentLoop({
      ctx: CTX,
      system: "static",
      tools: [tool],
      body: "on my way",
      history: [],
      model: CLAUDE_HAIKU,
      agentName: "test_agent",
    });

    expect(mockCallClaude).toHaveBeenCalledTimes(3);
    expect(mockCallClaude.mock.calls[0]![0].model).toBe(CLAUDE_HAIKU);
    expect(mockCallClaude.mock.calls[1]![0].model).toBe("claude-sonnet-4-6");
    expect(handler).toHaveBeenCalledTimes(1);
    expect(result.text).toBe("marked");
  });

  it("retries the iteration on Sonnet when Haiku tool JSON fails validation", async () => {
    const handler = vi.fn().mockResolvedValue("ok");
    const tool: AkTool = {
      name: "lookup_this_visit",
      description: "lookup",
      parameters: z.object({
        when: z.string(),
      }),
      handler,
    };

    mockCallClaude
      .mockResolvedValueOnce({
        content: null,
        toolUses: [{ id: "tu_h", name: "lookup_this_visit", input: { when: 12 } }],
        stopReason: "tool_use",
        usage: { inputTokens: 40, outputTokens: 8, cachedInputTokens: 0, cacheCreationTokens: 0 },
      })
      .mockResolvedValueOnce({
        content: null,
        toolUses: [{ id: "tu_s", name: "lookup_this_visit", input: { when: "thursday" } }],
        stopReason: "tool_use",
        usage: { inputTokens: 50, outputTokens: 10, cachedInputTokens: 0, cacheCreationTokens: 0 },
      })
      .mockResolvedValueOnce({
        content: "thursday at 2",
        toolUses: [],
        stopReason: "end_turn",
        usage: { inputTokens: 40, outputTokens: 6, cachedInputTokens: 0, cacheCreationTokens: 0 },
      });

    const result = await runAgentLoop({
      ctx: CTX,
      system: "static",
      tools: [tool],
      body: "are we still on thursday?",
      history: [],
      model: CLAUDE_HAIKU,
      agentName: "test_agent",
    });

    expect(mockCallClaude.mock.calls[1]![0].model).toBe("claude-sonnet-4-6");
    expect(handler).toHaveBeenCalledWith({ when: "thursday" }, null);
    expect(result.text).toBe("thursday at 2");
  });

  it("does not escalate when already on Sonnet", async () => {
    const handler = vi.fn().mockResolvedValue("ok");
    const tool = { name: "mark_job_status", handler } as unknown as AkTool;
    endTurnAfterToolUse("mark_job_status", { transition: "on_my_way" });

    await runAgentLoop({
      ctx: CTX,
      system: "static",
      tools: [tool],
      body: "on my way",
      history: [],
      model: "claude-sonnet-4-6",
      agentName: "test_agent",
    });

    expect(mockCallClaude).toHaveBeenCalledTimes(2);
    expect(mockCallClaude.mock.calls[0]![0].model).toBe("claude-sonnet-4-6");
    expect(handler).toHaveBeenCalledTimes(1);
  });
});

describe("runAgentLoop — tool input validation", () => {
  it("passes the parsed (defaults-applied) input to the handler when a Zod schema is present", async () => {
    const handler = vi.fn().mockResolvedValue("ok");
    const tool: AkTool = {
      name: "log_expense",
      description: "logs an expense",
      parameters: z.object({
        name: z.string(),
        // Zod's safeParse fills this in when the model omits it; the
        // handler must see the parsed value, not the raw tool_use input.
        category: z.string().default("other"),
      }),
      handler,
    };

    endTurnAfterToolUse("log_expense", { name: "Home Depot" });

    const result = await runAgentLoop({
      ctx: CTX,
      system: "static",
      tools: [tool],
      body: "45 home depot",
      history: [],
      agentName: "test_agent",
    });

    expect(handler).toHaveBeenCalledWith({ name: "Home Depot", category: "other" }, null);
    expect(result.toolCalls[0]!.result).toBe("ok");
  });

  it("returns a clean Error tool_result and never calls the handler when input fails validation", async () => {
    const handler = vi.fn().mockResolvedValue("should not run");
    const tool: AkTool = {
      name: "log_expense",
      description: "logs an expense",
      parameters: z.object({
        name: z.string(),
        amountCents: z.number().int().positive(),
      }),
      handler,
    };

    // Missing required fields entirely.
    endTurnAfterToolUse("log_expense", { name: "Home Depot" });

    const result = await runAgentLoop({
      ctx: CTX,
      system: "static",
      tools: [tool],
      body: "log an expense",
      history: [],
      agentName: "test_agent",
    });

    expect(handler).not.toHaveBeenCalled();
    expect(result.toolCalls[0]!.result).toMatch(/^Error: invalid input for tool "log_expense"/);
    expect(result.toolCalls[0]!.result).toContain("amountCents");
  });

  it("still executes tools that have no parameters schema (fails open)", async () => {
    const handler = vi.fn().mockResolvedValue("today's schedule is empty");
    // Mirrors the plain test-mock tool shape used across other agent tests ,
    // no `parameters` field at all.
    const tool = { name: "get_today_schedule", handler } as unknown as AkTool;

    endTurnAfterToolUse("get_today_schedule", {});

    const result = await runAgentLoop({
      ctx: CTX,
      system: "static",
      tools: [tool],
      body: "what's on today?",
      history: [],
      agentName: "test_agent",
    });

    expect(handler).toHaveBeenCalledWith({}, null);
    expect(result.toolCalls[0]!.result).toBe("today's schedule is empty");
  });
});

describe("runAgentLoop — streaming callbacks", () => {
  it("fires onToolCall before and onToolResult after each tool execution", async () => {
    const handler = vi.fn().mockResolvedValue("2 jobs tomorrow");
    const tool = { name: "get_schedule", handler } as unknown as AkTool;

    endTurnAfterToolUse("get_schedule", { day: "tomorrow" });

    const events: string[] = [];
    const onToolCall = vi.fn(() => {
      events.push("call");
    });
    const onToolResult = vi.fn(() => {
      events.push("result");
    });

    const result = await runAgentLoop({
      ctx: CTX,
      system: "static",
      tools: [tool],
      body: "what's tomorrow?",
      history: [],
      agentName: "test_agent",
      onToolCall,
      onToolResult,
    });

    expect(onToolCall).toHaveBeenCalledWith("get_schedule", { day: "tomorrow" });
    expect(onToolResult).toHaveBeenCalledWith(
      "get_schedule",
      "2 jobs tomorrow",
      undefined,
    );
    expect(events).toEqual(["call", "result"]);
    expect(result.text).toBe("done");
  });

  it("swallows callback failures so a broken observer never breaks the turn", async () => {
    const handler = vi.fn().mockResolvedValue("ok");
    const tool = { name: "get_schedule", handler } as unknown as AkTool;

    endTurnAfterToolUse("get_schedule", {});

    const result = await runAgentLoop({
      ctx: CTX,
      system: "static",
      tools: [tool],
      body: "hi",
      history: [],
      agentName: "test_agent",
      onToolCall: () => {
        throw new Error("observer boom");
      },
    });

    expect(handler).toHaveBeenCalled();
    expect(result.text).toBe("done");
  });
});

describe("runAgentLoop — mid-turn thread send", () => {
  it("flushes substance text once when the model speaks and calls a tool", async () => {
    const handler = vi.fn().mockResolvedValue("ok");
    const tool = { name: "request_callback", handler } as unknown as AkTool;
    const onThreadSend = vi.fn();

    mockCallClaude
      .mockResolvedValueOnce({
        content: "I'll text Avery to lock 5pm.",
        toolUses: [{ id: "tu_1", name: "request_callback", input: { note: "lock 5pm" } }],
        stopReason: "tool_use",
        usage: { inputTokens: 40, outputTokens: 12, cachedInputTokens: 0, cacheCreationTokens: 0 },
      })
      .mockResolvedValueOnce({
        content: "I'll text Avery to lock 5pm.",
        toolUses: [],
        stopReason: "end_turn",
        usage: { inputTokens: 30, outputTokens: 8, cachedInputTokens: 0, cacheCreationTokens: 0 },
      });

    const result = await runAgentLoop({
      // Legacy "speak while working" mode (off by default).
      flushBeforeTools: true,
      ctx: CTX,
      system: "static",
      tools: [tool],
      body: "yes",
      history: [],
      agentName: "test_agent",
      onThreadSend,
    });

    expect(onThreadSend).toHaveBeenCalledTimes(1);
    expect(onThreadSend).toHaveBeenCalledWith("I'll text Avery to lock 5pm.", []);
    expect(handler).toHaveBeenCalledOnce();
    expect(result.threadSent).toBe(true);
    expect(result.text).toBe("I'll text Avery to lock 5pm.");
  });

  it("drops a stall phrase and waits for the real answer", async () => {
    const handler = vi.fn().mockResolvedValue("$45/hr");
    const tool = { name: "get_provider_service_menu", handler } as unknown as AkTool;
    const onThreadSend = vi.fn();

    mockCallClaude
      .mockResolvedValueOnce({
        content: "One moment",
        toolUses: [{ id: "tu_1", name: "get_provider_service_menu", input: {} }],
        stopReason: "tool_use",
        usage: { inputTokens: 40, outputTokens: 8, cachedInputTokens: 0, cacheCreationTokens: 0 },
      })
      .mockResolvedValueOnce({
        content: "Deck wash is $45/hr.",
        toolUses: [],
        stopReason: "end_turn",
        usage: { inputTokens: 30, outputTokens: 8, cachedInputTokens: 0, cacheCreationTokens: 0 },
      });

    const result = await runAgentLoop({
      ctx: CTX,
      system: "static",
      tools: [tool],
      body: "whats the fee?",
      history: [],
      agentName: "test_agent",
      onThreadSend,
    });

    expect(onThreadSend).toHaveBeenCalledTimes(1);
    // Tool calls so far ride along so the sender can attach a draft Link.
    expect(onThreadSend).toHaveBeenCalledWith("Deck wash is $45/hr.", [
      expect.objectContaining({ name: "get_provider_service_menu" }),
    ]);
    expect(result.text).toBe("Deck wash is $45/hr.");
  });

  it("does not send a duplicate final bubble", async () => {
    const handler = vi.fn().mockResolvedValue("ok");
    const tool = { name: "request_callback", handler } as unknown as AkTool;
    const onThreadSend = vi.fn();

    mockCallClaude
      .mockResolvedValueOnce({
        content: "I'll text Avery to lock 5pm.",
        toolUses: [{ id: "tu_1", name: "request_callback", input: {} }],
        stopReason: "tool_use",
        usage: { inputTokens: 40, outputTokens: 8, cachedInputTokens: 0, cacheCreationTokens: 0 },
      })
      .mockResolvedValueOnce({
        content: "I'll text Avery to lock 5pm.",
        toolUses: [],
        stopReason: "end_turn",
        usage: { inputTokens: 30, outputTokens: 8, cachedInputTokens: 0, cacheCreationTokens: 0 },
      });

    await runAgentLoop({
      ctx: CTX,
      system: "static",
      tools: [tool],
      body: "yes",
      history: [],
      agentName: "test_agent",
      onThreadSend,
    });

    expect(onThreadSend).toHaveBeenCalledTimes(1);
  });

  const usage = { inputTokens: 40, outputTokens: 8, cachedInputTokens: 0, cacheCreationTokens: 0 };
  const moveTool = () =>
    ({
      name: "reschedule_calendar_invite",
      handler: vi.fn().mockResolvedValue("OK: Moved to Mon Nov 23 at 10:00 AM."),
    }) as unknown as AkTool;
  // Two notes used both bubbles, the confirmation was dropped.
  const narrateTwiceThenReply = () =>
    mockCallClaude
      .mockResolvedValueOnce({
        content: "Next Monday from today (Thu Nov 19) is Nov 23.",
        toolUses: [{ id: "tu_1", name: "reschedule_calendar_invite", input: {} }],
        stopReason: "tool_use",
        usage,
      })
      .mockResolvedValueOnce({
        content: "No existing invite to move, so I'll create a new one.",
        toolUses: [{ id: "tu_2", name: "reschedule_calendar_invite", input: {} }],
        stopReason: "tool_use",
        usage,
      })
      .mockResolvedValueOnce({
        content: "You're set for Monday, Nov 23 at 10am.",
        toolUses: [],
        stopReason: "end_turn",
        usage,
      });

  it("drops narration before tools and delivers the final reply", async () => {
    const onThreadSend = vi.fn();
    narrateTwiceThenReply();

    const result = await runAgentLoop({
      ctx: CTX,
      system: "static",
      tools: [moveTool()],
      body: "can we do next monday at 10",
      history: [],
      agentName: "test_agent",
      onThreadSend,
    });

    expect(onThreadSend).toHaveBeenCalledTimes(1);
    expect(onThreadSend.mock.calls[0]![0]).toBe("You're set for Monday, Nov 23 at 10am.");
    expect(result.threadSent).toBe(true);
    expect(result.text).toBe("You're set for Monday, Nov 23 at 10am.");
  });

  it("never lets pre-tool bubbles take the last slot", async () => {
    const onThreadSend = vi.fn();
    mockCallClaude
      .mockResolvedValueOnce({
        content: "Thursday at 2 works.",
        toolUses: [{ id: "tu_1", name: "reschedule_calendar_invite", input: {} }],
        stopReason: "tool_use",
        usage,
      })
      .mockResolvedValueOnce({
        content: "Deck wash is 45 an hour.",
        toolUses: [{ id: "tu_2", name: "reschedule_calendar_invite", input: {} }],
        stopReason: "tool_use",
        usage,
      })
      .mockResolvedValueOnce({
        content: "Locked in: Thursday at 2pm.",
        toolUses: [],
        stopReason: "end_turn",
        usage,
      });

    const result = await runAgentLoop({
      // Legacy "speak while working" mode (off by default).
      flushBeforeTools: true,
      ctx: CTX,
      system: "static",
      tools: [moveTool()],
      body: "thursday at 2?",
      history: [],
      agentName: "test_agent",
      onThreadSend,
    });

    expect(onThreadSend.mock.calls.map((c) => c[0])).toEqual([
      "Thursday at 2 works.",
      "Locked in: Thursday at 2pm.",
    ]);
    expect(result.text).toBe("Thursday at 2 works.\n\nLocked in: Thursday at 2pm.");
  });

  it("flushBeforeTools false: no pre-tool sends, exactly one final send", async () => {
    const onThreadSend = vi.fn();
    mockCallClaude
      .mockResolvedValueOnce({
        content: "Thursday at 2 works.",
        toolUses: [{ id: "tu_1", name: "reschedule_calendar_invite", input: {} }],
        stopReason: "tool_use",
        usage,
      })
      .mockResolvedValueOnce({
        content: "The existing visit is Wed, Nov 18 at 12:00 PM, so I'll move it.",
        toolUses: [{ id: "tu_2", name: "reschedule_calendar_invite", input: {} }],
        stopReason: "tool_use",
        usage,
      })
      .mockResolvedValueOnce({
        content: "Locked in: Thursday at 2pm.",
        toolUses: [],
        stopReason: "end_turn",
        usage,
      });

    const result = await runAgentLoop({
      ctx: { ...CTX, mode: "customer_group" as const },
      system: "static",
      tools: [moveTool()],
      body: "thursday at 2?",
      history: [],
      agentName: "test_agent",
      onThreadSend,
      flushBeforeTools: false,
    });

    expect(onThreadSend).toHaveBeenCalledTimes(1);
    expect(onThreadSend).toHaveBeenCalledWith("Locked in: Thursday at 2pm.", [
      expect.objectContaining({ id: "tu_1" }),
      expect.objectContaining({ id: "tu_2" }),
    ]);
    expect(result.threadSent).toBe(true);
    expect(result.text).toBe("Locked in: Thursday at 2pm.");
  });

  it("does not flush when onThreadSend is omitted", async () => {
    const handler = vi.fn().mockResolvedValue("ok");
    const tool = { name: "request_callback", handler } as unknown as AkTool;

    mockCallClaude
      .mockResolvedValueOnce({
        content: "I'll text Avery.",
        toolUses: [{ id: "tu_1", name: "request_callback", input: {} }],
        stopReason: "tool_use",
        usage: { inputTokens: 40, outputTokens: 8, cachedInputTokens: 0, cacheCreationTokens: 0 },
      })
      .mockResolvedValueOnce({
        content: "I'll text Avery.",
        toolUses: [],
        stopReason: "end_turn",
        usage: { inputTokens: 30, outputTokens: 8, cachedInputTokens: 0, cacheCreationTokens: 0 },
      });

    const result = await runAgentLoop({
      ctx: CTX,
      system: "static",
      tools: [tool],
      body: "yes",
      history: [],
      agentName: "test_agent",
    });

    expect(result.threadSent).toBeUndefined();
    expect(result.text).toBe("I'll text Avery.");
  });
});

describe("runAgentLoop — PostHog tool analytics", () => {
  it("emits agent_tool_called once per successful tool", async () => {
    const handler = vi.fn().mockResolvedValue("ok");
    const tool = { name: "create_quote", handler } as unknown as AkTool;
    endTurnAfterToolUse("create_quote", { customerName: "Pat" });

    await runAgentLoop({
      ctx: CTX,
      system: "static",
      tools: [tool],
      body: "quote for Pat",
      history: [],
      agentName: "test_agent",
    });

    expect(mockTrackServerEvent).toHaveBeenCalledTimes(1);
    expect(mockTrackServerEvent).toHaveBeenCalledWith({
      distinctId: "actor-1",
      event: "agent_tool_called",
      providerProfileId: "tenant-1",
      properties: {
        tool_name: "create_quote",
        conversation_mode: "provider_dm",
        conversation_id: "conv-1",
        success: true,
      },
    });
  });

  it("marks success false when the tool result is an Error string", async () => {
    const handler = vi.fn().mockRejectedValue(new Error("boom"));
    const tool = { name: "create_quote", handler } as unknown as AkTool;
    endTurnAfterToolUse("create_quote", {});

    await runAgentLoop({
      ctx: CTX,
      system: "static",
      tools: [tool],
      body: "quote",
      history: [],
      agentName: "test_agent",
    });

    expect(mockTrackServerEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        properties: expect.objectContaining({ success: false, tool_name: "create_quote" }),
      }),
    );
  });

  it("skips analytics for the Village house tenant", async () => {
    const handler = vi.fn().mockResolvedValue("ok");
    const tool = { name: "relay_to_customer", handler } as unknown as AkTool;
    endTurnAfterToolUse("relay_to_customer", {});

    await runAgentLoop({
      ctx: { ...CTX, tenantId: VILLAGE_HOUSE_TENANT_ID },
      system: "static",
      tools: [tool],
      body: "help",
      history: [],
      agentName: "support_agent",
    });

    expect(mockTrackServerEvent).not.toHaveBeenCalled();
  });

  it("does not throw when trackServerEvent rejects", async () => {
    mockTrackServerEvent.mockRejectedValueOnce(new Error("posthog down"));
    const handler = vi.fn().mockResolvedValue("ok");
    const tool = { name: "get_schedule", handler } as unknown as AkTool;
    endTurnAfterToolUse("get_schedule", {});

    const result = await runAgentLoop({
      ctx: CTX,
      system: "static",
      tools: [tool],
      body: "hi",
      history: [],
      agentName: "test_agent",
    });

    expect(result.text).toBe("done");
    expect(handler).toHaveBeenCalled();
  });

  it("returns fallback instead of throwing when history is missing tool_use.id", async () => {
    mockCallClaude.mockRejectedValueOnce(
      new Error('400 messages.10.content.0.tool_use.id: Field required'),
    );

    const result = await runAgentLoop({
      ctx: CTX,
      system: "static",
      tools: [],
      body: "When r u free?",
      history: [],
      agentName: "provider_agent",
      maxIterFallback: "Let me get back to you on that.",
    });

    expect(result.text).toBe("Let me get back to you on that.");
    expect(mockCallClaude).toHaveBeenCalledOnce();
  });
});

describe("runAgentLoop: TAPBACK line", () => {
  const usage = { inputTokens: 10, outputTokens: 4, cachedInputTokens: 0, cacheCreationTokens: 0 };

  it("tapback alone: reports the reaction, fires onTapback, and leaves no text", async () => {
    mockCallClaude.mockResolvedValueOnce({
      content: "TAPBACK: love",
      toolUses: [],
      stopReason: "end_turn",
      usage,
    });
    const onTapback = vi.fn();

    const result = await runAgentLoop({
      ctx: CTX,
      system: "static",
      tools: [],
      body: "thanks so much!",
      history: [],
      onTapback,
    });

    expect(result.reaction).toBe("love");
    expect(result.text).toBeNull();
    expect(onTapback).toHaveBeenCalledOnce();
    expect(onTapback).toHaveBeenCalledWith("love");
  });

  it("tapback plus text: strips the line and fires the tapback before the bubble", async () => {
    mockCallClaude.mockResolvedValueOnce({
      content: "TAPBACK: like\nSee you Thursday at 9.",
      toolUses: [],
      stopReason: "end_turn",
      usage,
    });
    const order: string[] = [];
    const onTapback = vi.fn(async (r: string) => {
      order.push(`tapback:${r}`);
    });
    const onThreadSend = vi.fn(async (text: string) => {
      order.push(`send:${text}`);
    });

    const result = await runAgentLoop({
      ctx: CTX,
      system: "static",
      tools: [],
      body: "great, thursday works",
      history: [],
      onTapback,
      onThreadSend,
    });

    expect(order).toEqual(["tapback:like", "send:See you Thursday at 9."]);
    expect(result.reaction).toBe("like");
    expect(result.text).toBe("See you Thursday at 9.");
  });

  it("tapback alone on the talk path never reaches onThreadSend", async () => {
    mockCallClaude.mockResolvedValueOnce({
      content: "TAPBACK: love",
      toolUses: [],
      stopReason: "end_turn",
      usage,
    });
    const onThreadSend = vi.fn();

    const result = await runAgentLoop({
      ctx: CTX,
      system: "static",
      tools: [],
      body: "thank you!!",
      history: [],
      onThreadSend,
    });

    expect(onThreadSend).not.toHaveBeenCalled();
    expect(result.text).toBeNull();
    expect(result.reaction).toBe("love");
  });

  it("only the first TAPBACK in a turn counts, even across tool iterations", async () => {
    const handler = vi.fn().mockResolvedValue("ok");
    const tool = { name: "get_today_schedule", handler } as unknown as AkTool;
    mockCallClaude
      .mockResolvedValueOnce({
        content: "TAPBACK: like",
        toolUses: [{ id: "tu_1", name: "get_today_schedule", input: {} }],
        stopReason: "tool_use",
        usage,
      })
      .mockResolvedValueOnce({
        content: "TAPBACK: love\nYou're clear after 3.",
        toolUses: [],
        stopReason: "end_turn",
        usage,
      });
    const onTapback = vi.fn();

    const result = await runAgentLoop({
      ctx: CTX,
      system: "static",
      tools: [tool],
      body: "thanks, am I free later?",
      history: [],
      onTapback,
    });

    expect(onTapback).toHaveBeenCalledOnce();
    expect(onTapback).toHaveBeenCalledWith("like");
    expect(result.reaction).toBe("like");
    expect(result.text).toBe("You're clear after 3.");
  });

  it("a failing onTapback never breaks the turn", async () => {
    mockCallClaude.mockResolvedValueOnce({
      content: "Done.\nTAPBACK: like",
      toolUses: [],
      stopReason: "end_turn",
      usage,
    });

    const result = await runAgentLoop({
      ctx: CTX,
      system: "static",
      tools: [],
      body: "ok",
      history: [],
      onTapback: vi.fn().mockRejectedValue(new Error("blooio down")),
    });

    expect(result.text).toBe("Done.");
    expect(result.reaction).toBe("like");
  });

  it("text without a TAPBACK line is unchanged and has no reaction", async () => {
    mockCallClaude.mockResolvedValueOnce({
      content: "Deck wash is $45/hr.",
      toolUses: [],
      stopReason: "end_turn",
      usage,
    });
    const onTapback = vi.fn();

    const result = await runAgentLoop({
      ctx: CTX,
      system: "static",
      tools: [],
      body: "price?",
      history: [],
      onTapback,
    });

    expect(result).not.toHaveProperty("reaction");
    expect(result.text).toBe("Deck wash is $45/hr.");
    expect(onTapback).not.toHaveBeenCalled();
  });
});

describe("replyWithRecordOnlyTools", () => {
  // Some cases finish before the queued follow-up is used; drop it between tests.
  beforeEach(() => mockCallClaude.mockReset());
  const usage = { inputTokens: 100, outputTokens: 10, cachedInputTokens: 0, cacheCreationTokens: 0 };
  const saveAndReply = (toolUses: Array<{ id: string; name: string; input: unknown }>) =>
    mockCallClaude.mockResolvedValueOnce({
      content: "Queens, got it. What do you charge for a driveway?",
      toolUses,
      stopReason: "tool_use",
      usage,
    });
  const followUp = () =>
    mockCallClaude.mockResolvedValueOnce({
      content: "follow-up reply",
      toolUses: [],
      stopReason: "end_turn",
      usage,
    });
  const recordTool = (result: string) =>
    ({
      name: "record_signup_details",
      handler: vi.fn().mockResolvedValue(result),
    }) as unknown as AkTool & { handler: ReturnType<typeof vi.fn> };
  const run = (tools: AkTool[], replyWithRecordOnlyTools = true) =>
    runAgentLoop({
      ctx: CTX,
      system: "static",
      tools,
      body: "Queens NY",
      history: [],
      agentName: "prospect_agent",
      replyWithRecordOnlyTools,
    });

  it("sends the reply written with a save, in one Claude call", async () => {
    const tool = recordTool("OK: Saved. Still missing for signup: email.");
    saveAndReply([{ id: "tu_1", name: "record_signup_details", input: { serviceArea: "Queens, NY" } }]);
    followUp();

    const result = await run([tool]);

    expect(mockCallClaude).toHaveBeenCalledTimes(1);
    expect(tool.handler).toHaveBeenCalledOnce();
    expect(result.text).toBe("Queens, got it. What do you charge for a driveway?");
    expect(result.toolCalls.map((c) => c.name)).toEqual(["record_signup_details"]);
  });

  it("waits for Claude when the save names a next step (the signup link)", async () => {
    const tool = recordTool("OK: Saved. Next step: call send_signup_link and share the link.");
    saveAndReply([{ id: "tu_1", name: "record_signup_details", input: { email: "a@b.example.com" } }]);
    followUp();

    const result = await run([tool]);

    expect(mockCallClaude).toHaveBeenCalledTimes(2);
    expect(result.text).toBe("follow-up reply");
  });

  it("waits for Claude when a save fails, so it can fix the detail", async () => {
    const tool = recordTool("FAILED: signup draft not found");
    saveAndReply([{ id: "tu_1", name: "record_signup_details", input: {} }]);
    followUp();

    expect((await run([tool])).text).toBe("follow-up reply");
    expect(mockCallClaude).toHaveBeenCalledTimes(2);
  });

  it("waits for Claude when any tool in the response is not record-only", async () => {
    const save = recordTool("OK: Saved.");
    const link = {
      name: "send_signup_link",
      handler: vi.fn().mockResolvedValue("OK: https://example.com/join/x"),
    } as unknown as AkTool;
    saveAndReply([
      { id: "tu_1", name: "record_signup_details", input: {} },
      { id: "tu_2", name: "send_signup_link", input: {} },
    ]);
    followUp();

    expect((await run([save, link])).text).toBe("follow-up reply");
    expect(mockCallClaude).toHaveBeenCalledTimes(2);
  });

  it("waits for Claude when the save came with no reply text", async () => {
    const tool = recordTool("OK: Saved.");
    mockCallClaude.mockResolvedValueOnce({
      content: null,
      toolUses: [{ id: "tu_1", name: "record_signup_details", input: {} }],
      stopReason: "tool_use",
      usage,
    });
    followUp();

    expect((await run([tool])).text).toBe("follow-up reply");
    expect(mockCallClaude).toHaveBeenCalledTimes(2);
  });

  it("keeps the normal loop for agents that do not opt in", async () => {
    const tool = recordTool("OK: Saved.");
    saveAndReply([{ id: "tu_1", name: "record_signup_details", input: {} }]);
    followUp();

    expect((await run([tool], false)).text).toBe("follow-up reply");
    expect(mockCallClaude).toHaveBeenCalledTimes(2);
  });
});
