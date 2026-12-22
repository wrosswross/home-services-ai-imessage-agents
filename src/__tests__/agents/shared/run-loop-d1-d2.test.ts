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


const usage = { inputTokens: 1, outputTokens: 1, cachedInputTokens: 0, cacheCreationTokens: 0 };
const tool = (name: string) =>
  ({ name, description: name, parameters: z.object({}), handler: async () => "OK: done" }) as unknown as AkTool;

beforeEach(() => {
  vi.clearAllMocks();
  mockCallClaude.mockReset();
  mockTrackServerEvent.mockReset();
  mockTrackServerEvent.mockResolvedValue(undefined);
});

describe("final text only", () => {
  it("never sends text the model writes before its tools; only the reply", async () => {
    mockCallClaude
      .mockResolvedValueOnce({
        content: "I'll look up Ms. Turley first. Conversation focus shows a Sandra Turley.",
        toolUses: [{ id: "tu_1", name: "lookup_customer", input: {} }],
        stopReason: "tool_use",
        usage,
      })
      .mockResolvedValueOnce({ content: "Ready to send: Sandra Turley $85.", toolUses: [], stopReason: "end_turn", usage });
    const sent: string[] = [];
    await runAgentLoop({
      ctx: CTX,
      system: "s",
      body: "invoice sandra $85",
      history: [],
      tools: [tool("lookup_customer")],
      onThreadSend: (text) => {
        sent.push(text);
      },
    });
    expect(sent).toEqual(["Ready to send: Sandra Turley $85."]);
  });

  it("sends one 'On it.' while a slow call is still running after 8 seconds, then the reply", async () => {
    vi.useFakeTimers();
    try {
      mockCallClaude
        .mockResolvedValueOnce({ content: null, toolUses: [{ id: "tu_1", name: "lookup_customer", input: {} }], stopReason: "tool_use", usage })
        // The final model call is slow: the line fires during it, not after.
        .mockImplementationOnce(
          () =>
            new Promise((resolve) =>
              setTimeout(() => resolve({ content: "Added both for Sat.", toolUses: [], stopReason: "end_turn", usage }), 12_000),
            ),
        );
      const sent: Array<{ text: string; links: number }> = [];
      const done = runAgentLoop({
        ctx: CTX,
        system: "s",
        body: "add both",
        history: [],
        tools: [tool("lookup_customer")],
        onThreadSend: (text, toolCalls) => {
          sent.push({ text, links: toolCalls?.length ?? 0 });
        },
      });
      await vi.advanceTimersByTimeAsync(13_000);
      const out = await done;
      // The holding line carries no tool calls (no draft link), and does not
      // count as the reply having gone out.
      expect(sent).toEqual([
        { text: "On it.", links: 0 },
        { text: "Added both for Sat.", links: 1 },
      ]);
      expect(out.text).toBe("Added both for Sat.");
    } finally {
      vi.useRealTimers();
    }
  });

  it("never sends 'On it.' when the reply is ready before 8 seconds", async () => {
    vi.useFakeTimers();
    try {
      mockCallClaude.mockResolvedValueOnce({ content: "Done.", toolUses: [], stopReason: "end_turn", usage });
      const sent: string[] = [];
      await runAgentLoop({
        ctx: CTX,
        system: "s",
        body: "x",
        history: [],
        tools: [],
        onThreadSend: (text) => {
          sent.push(text);
        },
      });
      await vi.advanceTimersByTimeAsync(20_000);
      expect(sent).toEqual(["Done."]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("a holding line does not swallow the max-iterations fallback", async () => {
    vi.useFakeTimers();
    try {
      mockCallClaude.mockImplementation(
        () =>
          new Promise((resolve) =>
            setTimeout(
              () => resolve({ content: null, toolUses: [{ id: `tu_${Math.random()}`, name: "lookup_customer", input: {} }], stopReason: "tool_use", usage }),
              1_000,
            ),
          ),
      );
      const done = runAgentLoop({
        ctx: CTX,
        system: "s",
        body: "x",
        history: [],
        tools: [tool("lookup_customer")],
        maxIterFallback: "Still working on that.",
        onThreadSend: () => undefined,
      });
      await vi.advanceTimersByTimeAsync(60_000);
      const out = await done;
      expect(out.text).toBe("Still working on that.");
      // The caller sends out.text itself unless a real reply already went.
      expect(out.threadSent).toBeFalsy();
    } finally {
      vi.useRealTimers();
      mockCallClaude.mockReset();
    }
  });
});

describe("content guard on the reply", () => {
  const guard = (text: string) => (/conversation focus|dashboard update/i.test(text) ? { phrase: "x" } : null);

  it("rewrites a reply with internal wording once", async () => {
    mockCallClaude
      .mockResolvedValueOnce({ content: "Moved it (dashboard update).", toolUses: [], stopReason: "end_turn", usage })
      .mockResolvedValueOnce({ content: "Moved Bradley to Wed, Nov 18 at 11am.", toolUses: [], stopReason: "end_turn", usage });
    const sent: string[] = [];
    await runAgentLoop({
      ctx: CTX,
      system: "s",
      body: "move it",
      history: [],
      tools: [],
      contentGuard: guard,
      onThreadSend: (text) => {
        sent.push(text);
      },
    });
    expect(sent).toEqual(["Moved Bradley to Wed, Nov 18 at 11am."]);
    expect(mockCallClaude).toHaveBeenCalledTimes(2);
  });

  it("drops the sentences that still hit after a rewrite", async () => {
    mockCallClaude
      .mockResolvedValueOnce({ content: "Conversation focus shows Sandra. Ready: $85.", toolUses: [], stopReason: "end_turn", usage })
      .mockResolvedValueOnce({ content: "Conversation focus is Sandra. Ready: $85.", toolUses: [], stopReason: "end_turn", usage });
    const out = await runAgentLoop({ ctx: CTX, system: "s", body: "x", history: [], tools: [], contentGuard: guard });
    expect(out.text).toBe("Ready: $85.");
  });

  it("falls back to a plain line when nothing clean is left", async () => {
    mockCallClaude
      .mockResolvedValueOnce({ content: "Conversation focus shows Sandra.", toolUses: [], stopReason: "end_turn", usage })
      .mockRejectedValueOnce(new Error("overloaded"));
    const out = await runAgentLoop({ ctx: CTX, system: "s", body: "x", history: [], tools: [], contentGuard: guard });
    expect(out.text).toBe("Sorry, I hit a snag putting that into words. Can you ask me again?");
  });

  it("customer modes (guardFallback null) pass the original on for the gateway to hold, never an apology", async () => {
    mockCallClaude
      .mockResolvedValueOnce({ content: "Conversation focus shows Sandra.", toolUses: [], stopReason: "end_turn", usage })
      .mockRejectedValueOnce(new Error("overloaded"));
    const out = await runAgentLoop({
      ctx: CTX,
      system: "s",
      body: "x",
      history: [],
      tools: [],
      contentGuard: guard,
      guardFallback: null,
    });
    expect(out.text).toBe("Conversation focus shows Sandra.");
  });

  it("the rewrite is a fresh call with no tool history (the API rejects tool blocks without tools)", async () => {
    mockCallClaude
      .mockResolvedValueOnce({ content: null, toolUses: [{ id: "tu_1", name: "lookup_customer", input: {} }], stopReason: "tool_use", usage })
      .mockResolvedValueOnce({ content: "Conversation focus is Sandra. Ready: $85.", toolUses: [], stopReason: "end_turn", usage })
      .mockResolvedValueOnce({ content: "Ready: $85 for Sandra.", toolUses: [], stopReason: "end_turn", usage });
    const out = await runAgentLoop({ ctx: CTX, system: "s", body: "x", history: [], tools: [tool("lookup_customer")], contentGuard: guard });
    expect(out.text).toBe("Ready: $85 for Sandra.");
    const rewriteCall = mockCallClaude.mock.calls[2]![0] as { messages: Array<{ content: unknown }>; tools?: unknown };
    expect(rewriteCall.messages).toHaveLength(1);
    expect(typeof rewriteCall.messages[0]!.content).toBe("string");
    expect(rewriteCall.tools).toBeUndefined();
  });

  it("leaves a clean reply alone with no extra model call", async () => {
    mockCallClaude.mockResolvedValueOnce({ content: "Done.", toolUses: [], stopReason: "end_turn", usage });
    const out = await runAgentLoop({ ctx: CTX, system: "s", body: "x", history: [], tools: [], contentGuard: guard });
    expect(out.text).toBe("Done.");
    expect(mockCallClaude).toHaveBeenCalledTimes(1);
  });
});
