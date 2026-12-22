// Tests for the group classifier.
//
// Regex fast paths are deterministic: no LLM call needed.
// LLM path is tested by mocking callClaude.

import { describe, it, expect, vi, beforeEach } from "vitest";

const mockCallClaude = vi.hoisted(() => vi.fn());

vi.mock("@/lib/claude", async () => ({
  ...(await vi.importActual<typeof import("@/lib/claude")>("@/lib/claude")),
  callClaude: mockCallClaude,
}));
// The real claude module is spread in for its constants; stub its ledger
// client so the Prisma engine never loads.
vi.mock("@/lib/prisma", () => ({ prisma: {} }));

const mockLoggerWarn = vi.hoisted(() => vi.fn());

vi.mock("@/lib/logger", () => ({
  logger: { warn: mockLoggerWarn, info: vi.fn(), error: vi.fn() },
}));

import {
  buildGroupClassifierPrompt,
  classifyGroupInbound,
  detectGroupCommand,
  hasExplicitVillageMention,
  villageHasOpenQuestion,
  type GroupClassifierInput,
  type GroupHistoryMessage,
} from "@/lib/group/classifier";
import type { Ctx } from "@/lib/resolver";
import { CLAUDE_HAIKU } from "@/lib/claude";

const CTX: Ctx = Object.freeze({
  conversationId: "conv-group-1",
  mode: "customer_group" as const,
  channel: "sms" as const,
  tenantId: "tenant-1",
  actorId: "actor-1",
  role: "homeowner" as const,
  participants: Object.freeze([]),
  scopedToProviderProfileId: null,
});

function makeInput(overrides: Partial<GroupClassifierInput> = {}): GroupClassifierInput {
  return {
    text: "hello",
    groupSize: 3,
    participantNames: [],
    recentMessages: [],
    msSinceLastBotReply: null,
    msSinceLastReaction: null,
    reactionsDisabled: false,
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("detectGroupCommand", () => {
  it("detects 'village quiet'", () => {
    expect(detectGroupCommand("village quiet")).toBe("quiet");
    expect(detectGroupCommand("village hush")).toBe("quiet");
  });

  it("detects 'village come back'", () => {
    expect(detectGroupCommand("village come back")).toBe("come_back");
    expect(detectGroupCommand("village wake up")).toBe("come_back");
  });

  it("returns null for unrelated text", () => {
    expect(detectGroupCommand("hey how are you")).toBeNull();
    expect(detectGroupCommand("village")).toBeNull();
  });
});

describe("hasExplicitVillageMention", () => {
  it("matches 'hey village'", () => {
    expect(hasExplicitVillageMention("hey village what time is the appointment?")).toBe(true);
  });

  it("matches '@village'", () => {
    expect(hasExplicitVillageMention("@village can you help?")).toBe(true);
  });

  it("does not match 'village' buried in an unrelated sentence", () => {
    expect(hasExplicitVillageMention("we live in a small village green")).toBe(false);
  });
});

describe("classifyGroupInbound", () => {
  it("explicit Village mention → speak: true, addressMode: named", async () => {
    const result = await classifyGroupInbound(
      makeInput({ text: "hey village what time is the job tomorrow?" }),
      CTX,
    );
    expect(result.speak).toBe(true);
    expect(result.addressMode).toBe("named");
    expect(mockCallClaude).not.toHaveBeenCalled();
  });

  it("'village quiet' command → speak: true, addressMode: command", async () => {
    const result = await classifyGroupInbound(
      makeInput({ text: "village quiet" }),
      CTX,
    );
    expect(result.speak).toBe(true);
    expect(result.addressMode).toBe("command");
    expect(result.reason).toBe("command:quiet");
    expect(mockCallClaude).not.toHaveBeenCalled();
  });

  it("'village come back' command → speak: true, addressMode: command", async () => {
    const result = await classifyGroupInbound(
      makeInput({ text: "village come back" }),
      CTX,
    );
    expect(result.speak).toBe(true);
    expect(result.addressMode).toBe("command");
    expect(result.reason).toBe("command:come_back");
  });

  it("message within 15s of last bot reply → speak: false, reason: cooldown_active", async () => {
    const result = await classifyGroupInbound(
      makeInput({
        text: "sounds good",
        msSinceLastBotReply: 8_000, // 8s, hard cooldown window
      }),
      CTX,
    );
    expect(result.speak).toBe(false);
    expect(result.reason).toBe("cooldown_active");
    expect(mockCallClaude).not.toHaveBeenCalled();
  });

  it("provider-intro pattern → speak: true, introducedThirdParty.trade set", async () => {
    const result = await classifyGroupInbound(
      makeInput({ text: "this is Mike the plumber, any questions for him?" }),
      CTX,
    );
    expect(result.speak).toBe(true);
    expect(result.introducedThirdParty).not.toBeNull();
    expect(result.introducedThirdParty?.trade).toBe("plumbing");
    expect(mockCallClaude).not.toHaveBeenCalled();
  });

  it("generic chitchat → LLM path: speak: false when LLM says silent", async () => {
    mockCallClaude.mockResolvedValueOnce({
      content: JSON.stringify({
        speak: false,
        addressMode: "silent",
        reason: "chitchat_between_humans",
        continuesActiveLead: false,
        introducedThirdParty: null,
        reactionCandidate: { type: "like", reason: "polite message" },
      }),
      toolUses: [],
      stopReason: "end_turn",
      usage: { inputTokens: 100, outputTokens: 30, cachedInputTokens: 0, cacheCreationTokens: 0 },
    });

    const result = await classifyGroupInbound(
      makeInput({ text: "what's for dinner?" }),
      CTX,
    );

    expect(result.speak).toBe(false);
    expect(result.reason).toBe("chitchat_between_humans");
    expect(mockCallClaude).toHaveBeenCalledOnce();
    expect(mockCallClaude.mock.calls[0]![0].model).toBe(CLAUDE_HAIKU);
  });

  it("LLM path uses CLAUDE_HAIKU and purpose=classifier", async () => {
    mockCallClaude.mockResolvedValueOnce({
      content: JSON.stringify({ speak: false, addressMode: "silent", reason: "test", continuesActiveLead: false, introducedThirdParty: null, reactionCandidate: null }),
      toolUses: [],
      stopReason: "end_turn",
      usage: { inputTokens: 50, outputTokens: 20, cachedInputTokens: 0, cacheCreationTokens: 0 },
    });

    await classifyGroupInbound(makeInput({ text: "nice day today" }), CTX);

    expect(mockCallClaude.mock.calls[0]![0].model).toBe(CLAUDE_HAIKU);
    expect(mockCallClaude.mock.calls[0]![0].purpose).toBe("classifier");
    expect(mockCallClaude.mock.calls[0]![0].maxTokens).toBe(290);
    expect(mockCallClaude.mock.calls[0]![0].system).toContain(
      "Addressing another human by name does NOT make this silent",
    );
    expect(mockCallClaude.mock.calls[0]![0].messages[0].content).toContain(
      "Conversation mode: customer_group",
    );
  });

  it("LLM failure → falls back to speak: false, reason: llm_error", async () => {
    mockCallClaude.mockRejectedValueOnce(new Error("API timeout"));

    const result = await classifyGroupInbound(
      makeInput({ text: "some ambiguous message" }),
      CTX,
    );

    expect(result.speak).toBe(false);
    expect(result.reason).toBe("llm_error");
    expect(mockLoggerWarn).toHaveBeenCalledWith(
      "group_classifier.llm_error",
      expect.objectContaining({
        conversationId: CTX.conversationId,
        tenantId: CTX.tenantId,
        err: "API timeout",
      }),
    );
  });

  it("reactionsDisabled strips reactionCandidate from LLM response", async () => {
    mockCallClaude.mockResolvedValueOnce({
      content: JSON.stringify({
        speak: false,
        addressMode: "silent",
        reason: "test",
        continuesActiveLead: false,
        introducedThirdParty: null,
        reactionCandidate: { type: "like", reason: "would normally react" },
      }),
      toolUses: [],
      stopReason: "end_turn",
      usage: { inputTokens: 50, outputTokens: 20, cachedInputTokens: 0, cacheCreationTokens: 0 },
    });

    const result = await classifyGroupInbound(
      makeInput({ text: "nice", reactionsDisabled: true }),
      CTX,
    );

    expect(result.reactionCandidate).toBeNull();
  });

  it("any reply after Village asked a question reaches the agent, even inside cooldown", async () => {
    const recentMessages: GroupHistoryMessage[] = [
      {
        role: "assistant",
        content:
          "Want me to have Avery confirm the exact price for your back deck at 5pm today?",
        createdAt: new Date(),
      },
    ];

    const result = await classifyGroupInbound(
      makeInput({
        text: "If you can swing that, we'll be around",
        recentMessages,
        msSinceLastBotReply: 8_000,
      }),
      CTX,
    );

    expect(result.speak).toBe(true);
    expect(result.reason).toBe("reply_to_village_question");
    expect(result.continuesActiveLead).toBe(true);
    expect(mockCallClaude).not.toHaveBeenCalled();
  });
});

describe("buildGroupClassifierPrompt", () => {
  it("tells customer_group to own the book even when humans talk to each other", () => {
    const prompt = buildGroupClassifierPrompt("customer_group");
    expect(prompt).toContain("front desk");
    expect(prompt).toContain("Addressing another human by name does NOT make this silent");
    expect(prompt).toContain("peer-to-peer money");
    expect(prompt).toContain("invoices stay in the provider's private thread");
    expect(prompt).not.toContain("privately ping");
    expect(prompt).toContain("I can make 1pm work");
  });

  it("tells team_group that crew status is not household small talk", () => {
    const prompt = buildGroupClassifierPrompt("team_group");
    expect(prompt).toContain("crew ops thread");
    expect(prompt).toContain("otw to Maya");
    expect(prompt).not.toContain("invoices stay in the provider's private thread");
  });
});

describe("villageHasOpenQuestion", () => {
  it("is true when Village's last turn asked something", () => {
    expect(
      villageHasOpenQuestion([
        {
          role: "assistant",
          content: "Want me to have Avery confirm the exact price?",
          createdAt: new Date(),
        },
      ]),
    ).toBe(true);
  });

  it("is false when Village last made a statement", () => {
    expect(
      villageHasOpenQuestion([
        {
          role: "assistant",
          content: "Pressure washing is $45 per hour.",
          createdAt: new Date(),
        },
      ]),
    ).toBe(false);
  });
});
