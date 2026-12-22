import { beforeEach, describe, expect, it, vi } from "vitest";

const mockFindUniqueConversation = vi.hoisted(() => vi.fn());
const mockFindUniqueConvCtx = vi.hoisted(() => vi.fn());
const mockUpdateConvCtx = vi.hoisted(() => vi.fn());
const mockCreateConvCtx = vi.hoisted(() => vi.fn());
const mockGetOrCreateDraft = vi.hoisted(() => vi.fn());
const mockUpdateDraft = vi.hoisted(() => vi.fn());
const mockTrack = vi.hoisted(() => vi.fn());

vi.mock("@/lib/channels/blooio/v2-resources", () => ({
  blooioContactSupportsImessage: vi.fn(async () => false),
}));
vi.mock("@/lib/prospect/draft", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/prospect/draft")>()),
  getOrCreateSignupDraft: (...args: unknown[]) => mockGetOrCreateDraft(...args),
  updateSignupDraft: (...args: unknown[]) => mockUpdateDraft(...args),
}));
vi.mock("@/lib/prospect/track", () => ({
  trackProspectEvent: (...args: unknown[]) => mockTrack(...args),
}));
vi.mock("@/lib/prisma", () => ({
  prisma: {
    conversation: { findUnique: mockFindUniqueConversation },
    conversationContext: {
      findUnique: mockFindUniqueConvCtx,
      update: mockUpdateConvCtx,
      create: mockCreateConvCtx,
    },
  },
}));

import { VILLAGE_HOUSE_TENANT_ID } from "@/lib/constants";
import { handleFirstSessionInbound } from "@/lib/first-session/handle";
import {
  inferFirstSessionRole,
  isPlainTradeAnswer,
  looksLikeQuestion,
} from "@/lib/first-session/intent";

const CONV_ID = "conv-role-1";

function input(body: string) {
  return {
    conversationId: CONV_ID,
    mode: "homeowner_dm",
    tenantId: VILLAGE_HOUSE_TENANT_ID,
    scopedToProviderProfileId: null,
    body,
    senderPhone: "+14045550100",
  };
}

function factsWritten(): Record<string, unknown> {
  const call =
    mockCreateConvCtx.mock.calls.at(-1) ?? mockUpdateConvCtx.mock.calls.at(-1);
  return (call![0] as { data: { collectedFacts: Record<string, unknown> } })
    .data.collectedFacts;
}

function atState(facts: Record<string, unknown>) {
  mockFindUniqueConvCtx.mockResolvedValue({ collectedFacts: facts });
}

beforeEach(() => {
  vi.clearAllMocks();
  mockFindUniqueConversation.mockResolvedValue({ linkedProviderProfileId: null });
  mockFindUniqueConvCtx.mockResolvedValue(null);
  mockCreateConvCtx.mockResolvedValue({});
  mockUpdateConvCtx.mockResolvedValue({});
  mockGetOrCreateDraft.mockResolvedValue({ id: "draft-1" });
  mockUpdateDraft.mockResolvedValue({ id: "draft-1" });
});

describe("reading free text", () => {
  it("spots questions", () => {
    expect(looksLikeQuestion("how much is it")).toBe(true);
    expect(looksLikeQuestion("is this legit?")).toBe(true);
    expect(looksLikeQuestion("Pressure washing")).toBe(false);
  });

  it("tells a business owner from a homeowner when they say so", () => {
    expect(inferFirstSessionRole("I run a cleaning business")).toBe("home_service");
    expect(inferFirstSessionRole("we do lawn care in Decatur")).toBe("home_service");
    expect(inferFirstSessionRole("I need my gutters cleaned")).toBe("need_work");
    expect(inferFirstSessionRole("can you come wash my driveway")).toBe("need_work");
    expect(inferFirstSessionRole("hello")).toBeNull();
  });

  it("only treats short, plain replies as a trade name", () => {
    expect(isPlainTradeAnswer("window cleaning", false)).toBe(true);
    expect(isPlainTradeAnswer("ok", false)).toBe(false);
    expect(isPlainTradeAnswer("what do you mean", false)).toBe(false);
    expect(isPlainTradeAnswer("I need my lawn mowed", true)).toBe(false);
  });

  it("reads iPhone curly apostrophes like straight ones", () => {
    expect(inferFirstSessionRole("I\u2019m a detailer")).toBe("home_service");
    expect(
      inferFirstSessionRole("can y\u2019all come wash my driveway"),
    ).toBe("need_work");
    expect(isPlainTradeAnswer("I\u2019m a cleaner", true)).toBe(true);
  });

  it("never takes an emoji, punctuation, or a filler word as a trade", () => {
    for (const body of ["\u{1F44D}", "??", "...", "sure", "idk", "cool"]) {
      expect(isPlainTradeAnswer(body, false), body).toBe(false);
    }
  });
});

describe("unclear answers to the JOIN trade question", () => {
  it.each(["\u{1F44D}", "sure"])(
    "hands %s to the agent instead of saving it as a service",
    async (body) => {
      atState({ __first_session: "awaiting_join_trade", __first_session_join: true });
      const result = await handleFirstSessionInbound(input(body));
      expect(result).toEqual({ action: "prospect" });
      expect(mockUpdateDraft).not.toHaveBeenCalled();
    },
  );
});

describe("first text that already says who they are", () => {
  it("sends a homeowner request straight to the homeowner agent with their words", async () => {
    const result = await handleFirstSessionInbound(
      input("Hi, I need my gutters cleaned in Decatur"),
    );
    expect(result).toEqual({
      action: "homeowner",
      leftover: "Hi, I need my gutters cleaned in Decatur",
    });
    expect(factsWritten()).toMatchObject({ __first_session: "done" });
  });

  it("sends a business owner's question to the prospect agent", async () => {
    const result = await handleFirstSessionInbound(
      input("I run a cleaning business, how does this work?"),
    );
    expect(result).toEqual({ action: "prospect" });
    expect(factsWritten()).toMatchObject({ __first_session: "prospect" });
  });

  it("asks a business owner who didn't ask anything what would help most", async () => {
    const result = await handleFirstSessionInbound(
      input("I own a lawn care company"),
    );
    expect(["poll", "script"]).toContain(result.action);
    expect(factsWritten()).toMatchObject({ __first_session: "awaiting_path" });
  });

  it("still asks the role question when the text doesn't say", async () => {
    const result = await handleFirstSessionInbound(input("hey"));
    expect(result.action).toBe("script");
    expect(factsWritten()).toMatchObject({ __first_session: "awaiting_role" });
  });
});

describe("unclear answers to the role question", () => {
  it("re-asks once", async () => {
    atState({ __first_session: "awaiting_role" });
    const result = await handleFirstSessionInbound(input("hmm"));
    expect(result.action).toBe("script");
    expect(factsWritten()).toMatchObject({ __first_session_role_reasked: true });
  });

  it("hands a second unclear reply to the homeowner agent instead of asking a third time", async () => {
    atState({ __first_session: "awaiting_role", __first_session_role_reasked: true });
    const result = await handleFirstSessionInbound(input("what is village"));
    expect(result).toEqual({ action: "homeowner", leftover: "what is village" });
    expect(factsWritten()).toMatchObject({ __first_session: "done" });
  });

  it("sends a business owner's question to the prospect agent", async () => {
    atState({ __first_session: "awaiting_role" });
    const result = await handleFirstSessionInbound(
      input("I own a detailing business, what does it cost?"),
    );
    expect(result).toEqual({ action: "prospect" });
    expect(factsWritten()).toMatchObject({ __first_session: "prospect" });
  });

  it("starts text setup for an ad keyword texted in answer to the role question", async () => {
    atState({ __first_session: "awaiting_role" });
    const result = await handleFirstSessionInbound(input("WASH"));
    expect(result).toMatchObject({ action: "script" });
    expect(factsWritten()).toMatchObject({
      __first_session: "awaiting_join_business",
      __first_session_ad_keyword: "WASH",
    });
    expect(mockUpdateDraft).toHaveBeenCalledWith(
      { id: "draft-1" },
      { services: ["Pressure washing"] },
    );
  });

  it("keeps a homeowner's request as the message the homeowner agent answers", async () => {
    atState({ __first_session: "awaiting_role" });
    const result = await handleFirstSessionInbound(
      input("looking for someone to clean my gutters"),
    );
    expect(result).toEqual({
      action: "homeowner",
      leftover: "looking for someone to clean my gutters",
    });
  });
});
