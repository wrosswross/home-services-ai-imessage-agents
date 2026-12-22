// runProspectAgent never leaves a prospect on read: an empty or control-only
// agent reply becomes a re-ask of the next signup step.

import { beforeEach, describe, expect, it, vi } from "vitest";

const mockRunAgentLoop = vi.hoisted(() => vi.fn());
const mockFindDraftOrThrow = vi.hoisted(() => vi.fn());
const mockFindDraft = vi.hoisted(() => vi.fn());
const mockGetEntry = vi.hoisted(() => vi.fn());
const mockWarn = vi.hoisted(() => vi.fn());

vi.mock("@/lib/claude", () => ({ CLAUDE_MAIN_AGENT: "claude-sonnet-5-5" }));
vi.mock("@/agents/shared/run-loop", () => ({ runAgentLoop: mockRunAgentLoop }));
vi.mock("@/agents/shared/history", () => ({
  loadConversationHistory: vi.fn().mockResolvedValue([]),
}));
vi.mock("@/lib/tools/prospect/prospect-tools", () => ({
  buildProspectTools: vi.fn(() => []),
}));
vi.mock("@/lib/first-session/state", () => ({
  getFirstSessionEntry: mockGetEntry,
}));
vi.mock("@/lib/logger", () => ({
  logger: { info: vi.fn(), warn: mockWarn, error: vi.fn(), debug: vi.fn() },
}));
vi.mock("@/lib/prisma", () => ({
  prisma: {
    providerSignupDraft: {
      findUniqueOrThrow: mockFindDraftOrThrow,
      findUnique: mockFindDraft,
    },
    prospectSampleQuote: { count: vi.fn().mockResolvedValue(0) },
    prospectCustomer: { count: vi.fn().mockResolvedValue(0) },
    prospectRoutePlan: { count: vi.fn().mockResolvedValue(0) },
  },
}));

import { runProspectAgent } from "@/agents/prospect/run";
import { PROSPECT_FALLBACK_REPLY } from "@/lib/first-session/fallback";

const CTX = {
  conversationId: "5a3e0000-0000-4000-8000-000000000008",
  channel: "sms",
  mode: "homeowner_dm",
} as never;

const DRAFT = {
  id: "draft-1",
  firstName: null,
  lastName: null,
  businessName: null,
  email: null,
  serviceArea: null,
  services: ["Pressure washing"],
  homeBaseAddress: null,
  googlePlaceId: null,
  signupLinkSentAt: null,
  claimedAt: null,
};

beforeEach(() => {
  vi.clearAllMocks();
  mockFindDraftOrThrow.mockResolvedValue(DRAFT);
  mockFindDraft.mockResolvedValue(DRAFT);
  mockGetEntry.mockResolvedValue({ join: true, adKeyword: "JOIN", sawCards: false });
});

describe("runProspectAgent empty-reply guard", () => {
  it("passes a real reply through untouched", async () => {
    const reply = { text: "Love it! What area do you work in?", toolCalls: [] };
    mockRunAgentLoop.mockResolvedValue(reply);
    await expect(
      runProspectAgent(CTX, "Nick's Pressure Washing", "draft-1"),
    ).resolves.toBe(reply);
    expect(mockFindDraft).not.toHaveBeenCalled();
  });

  it("re-asks the business name when the agent says nothing", async () => {
    mockRunAgentLoop.mockResolvedValue({ text: null, toolCalls: [] });
    const result = await runProspectAgent(
      CTX,
      "Nick’s Pressure Washing & Co",
      "draft-1",
    );
    expect(result.text).toBe(
      "Sorry, I didn't quite catch that. What's your business called?",
    );
    expect(mockWarn).toHaveBeenCalledWith("prospect_agent.empty_reply", {
      conversationId: "5a3e0000-0000-4000-8000-000000000008",
      toolCalls: [],
    });
  });

  it("asks the next missing detail when the agent saved one but wrote no text", async () => {
    const toolCalls = [
      { id: "t1", name: "record_signup_details", input: {}, result: "ok" },
    ];
    mockRunAgentLoop.mockResolvedValue({ text: "  ", toolCalls });
    mockFindDraft.mockResolvedValue({
      ...DRAFT,
      businessName: "Nick's Pressure Washing & Co",
    });
    const result = await runProspectAgent(
      CTX,
      "Nick's Pressure Washing & Co",
      "draft-1",
    );
    expect(result.text).toBe(
      "Sorry, I didn't quite catch that. What area do you work in?",
    );
    expect(result.toolCalls).toBe(toolCalls);
  });

  it("treats a bare SILENT control line as no reply", async () => {
    mockRunAgentLoop.mockResolvedValue({ text: "SILENT", toolCalls: [] });
    mockGetEntry.mockResolvedValue({ join: false, adKeyword: "WASH", sawCards: true });
    const result = await runProspectAgent(CTX, "what's next", "draft-1");
    expect(result.text).toBe(PROSPECT_FALLBACK_REPLY);
  });

  it("stays silent after a closer instead of asking them to resend", async () => {
    mockRunAgentLoop.mockResolvedValue({ text: "SILENT", toolCalls: [] });
    mockGetEntry.mockResolvedValue({ join: false, adKeyword: "WASH", sawCards: true });
    const result = await runProspectAgent(CTX, "Awesome 😎", "draft-1");
    expect(result.text).toBeNull();
  });
});

describe("runProspectAgent: a lead from Village's Facebook form", () => {
  it("tells the agent Village asked app or call, and what they put on the form", async () => {
    mockGetEntry.mockResolvedValue({
      join: false,
      adKeyword: "META_LEAD",
      sawCards: false,
      metaLead: {
        platform: "ig",
        adminAccountId: "acc-1",
        answers: [{ question: "What service does your business offer?", answer: "Pressure washing" }],
      },
    });
    mockRunAgentLoop.mockResolvedValue({ text: "Sounds good. What's the best time for Avery to call you?", toolCalls: [] });
    await runProspectAgent(CTX, "call", "draft-1");
    const system = mockRunAgentLoop.mock.calls[0]![0].system as Array<{ text: string }>;
    const dynamic = system[1]!.text;
    expect(dynamic).toContain(
      "They filled out a Village lead form on Instagram. Village texted them first, asking whether they want access to the app or a quick call with Avery, our founder.",
    );
    expect(dynamic).toContain("If they want a call, bring in Avery and say in one line what they do.");
    expect(dynamic).toContain("On their Instagram form: What service does your business offer? Pressure washing");
  });
});
