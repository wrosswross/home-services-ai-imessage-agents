// JOIN step 3: "What's your business called?" Production:
// "Nick’s Pressure Washing & Co" went to the prospect agent, which replied
// with nothing, and the signup stalled. The answer is now scripted.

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
import { parseJoinBusinessName } from "@/lib/first-session/business-name";
import { handleFirstSessionInbound } from "@/lib/first-session/handle";
import {
  JOIN_BUSINESS_NAME_REPLY,
  JOIN_NEXT_QUESTION,
} from "@/lib/first-session/join";

const CONV_ID = "5a3e0000-0000-4000-8000-000000000008";

function input(body: string) {
  return {
    conversationId: CONV_ID,
    mode: "homeowner_dm",
    tenantId: VILLAGE_HOUSE_TENANT_ID,
    scopedToProviderProfileId: null,
    body,
    senderPhone: "+13175550100",
  };
}

function factsWritten(): Record<string, unknown> {
  const call =
    mockCreateConvCtx.mock.calls.at(-1) ?? mockUpdateConvCtx.mock.calls.at(-1);
  return (call![0] as { data: { collectedFacts: Record<string, unknown> } })
    .data.collectedFacts;
}

function inState(state: string) {
  mockFindUniqueConvCtx.mockResolvedValue({
    collectedFacts: {
      __first_session: state,
      __first_session_join: true,
      __first_session_ad_keyword: "JOIN",
    },
  });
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

describe("JOIN business name", () => {
  it("waits for the business name after the trade bubbles", async () => {
    inState("awaiting_join_trade");
    const result = await handleFirstSessionInbound(input("Pressure washing"));
    expect((result as { bubbles: string[] }).bubbles.at(-1)).toBe(
      JOIN_NEXT_QUESTION,
    );
    expect(factsWritten()).toMatchObject({
      __first_session: "awaiting_join_business",
    });
  });

  it("scripts the reply to Nick’s Pressure Washing & Co and saves the name", async () => {
    inState("awaiting_join_business");
    const result = await handleFirstSessionInbound(
      input("Nick’s Pressure Washing & Co"),
    );
    expect(result).toEqual({
      action: "script",
      text: JOIN_BUSINESS_NAME_REPLY,
    });
    expect(mockGetOrCreateDraft).toHaveBeenCalledWith({
      phoneE164: "+13175550100",
      conversationId: CONV_ID,
    });
    expect(mockUpdateDraft).toHaveBeenCalledWith(
      { id: "draft-1" },
      { businessName: "Nick's Pressure Washing & Co" },
    );
    // From here the prospect agent carries fast signup.
    expect(factsWritten()).toMatchObject({ __first_session: "prospect" });
    expect(mockTrack).toHaveBeenCalledWith(CONV_ID, "join_business_named", {});
  });

  it("asks for the next signup detail with no em dashes", () => {
    expect(JOIN_BUSINESS_NAME_REPLY).toMatch(/What area do you work in\?$/);
    expect(JOIN_BUSINESS_NAME_REPLY).not.toMatch(/name\?$/);
    expect(JOIN_BUSINESS_NAME_REPLY).not.toMatch(/—|–/);
  });

  it("re-asks the business name when they text JOIN again instead of restarting", async () => {
    inState("awaiting_join_business");
    const result = await handleFirstSessionInbound(input("join"));
    expect(result).toEqual({
      action: "script",
      text: JOIN_NEXT_QUESTION,
    });
    expect(mockUpdateDraft).not.toHaveBeenCalled();
    expect(mockCreateConvCtx).not.toHaveBeenCalled();
    expect(mockUpdateConvCtx).not.toHaveBeenCalled();
  });

  it.each([
    "how much does this cost?",
    "What is this",
    "I don't have a name yet",
    "idk",
    "\u{1F44D}",
    "ok",
    "I need my driveway pressure washed",
    "Nick's Pressure Washing. We do houses, driveways and decks around Carmel",
  ])(
    "hands %s to the agent (which must reply) and saves no name",
    async (body) => {
      inState("awaiting_join_business");
      const result = await handleFirstSessionInbound(input(body));
      expect(result).toEqual({ action: "prospect" });
      expect(mockUpdateDraft).not.toHaveBeenCalled();
      expect(factsWritten()).toMatchObject({ __first_session: "prospect" });
      expect(mockTrack).toHaveBeenCalledWith(CONV_ID, "join_business_unclear", {});
    },
  );
});

describe("parseJoinBusinessName", () => {
  it.each([
    ["Nick’s Pressure Washing & Co", "Nick's Pressure Washing & Co"],
    ["Nick's Pressure Washing LLC", "Nick's Pressure Washing LLC"],
    ["nicks pressure washing llc", "Nicks Pressure Washing LLC"],
    ["green & clean lawn care", "Green & Clean Lawn Care"],
    ["Shine On Detailing ✨\u{1F697}", "Shine On Detailing"],
    ["\u{1F9FC} Bubbles Cleaning Co.", "Bubbles Cleaning Co."],
    ["It’s called Bright Gutters", "Bright Gutters"],
    ["it's Big Dog Hauling!", "Big Dog Hauling"],
    ["my business is Fresh Cut Lawns.", "Fresh Cut Lawns"],
    ["We're called Pro Wash", "Pro Wash"],
    ["“A+ Pressure Washing”", "A+ Pressure Washing"],
    ["Avery's Lawn Care", "Avery's Lawn Care"],
    ["Do It Right Pressure Washing", "Do It Right Pressure Washing"],
    ["J&M Exteriors", "J&M Exteriors"],
    ["  Nick's   Pressure Washing  ", "Nick's Pressure Washing"],
  ])("reads %s as %s", (body, name) => {
    expect(parseJoinBusinessName(body)).toBe(name);
  });

  it.each([
    "",
    "   ",
    "\u{1F44D}",
    "???",
    "hi",
    "yes",
    "no",
    "idk",
    "none yet",
    "not yet",
    "I don't have one",
    "I dont have a business name",
    "just me",
    "what do you mean?",
    "how much is it",
    "who is this",
    "can you call me",
    "I need my gutters cleaned",
    "Nick's Pressure Washing. We do houses and driveways",
    "Nick's Pressure Washing\nNick Smith",
    "We are a small family owned pressure washing business serving Carmel, Fishers and Westfield",
  ])("does not read %j as a business name", (body) => {
    expect(parseJoinBusinessName(body)).toBeNull();
  });
});
