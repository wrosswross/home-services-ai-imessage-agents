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

import {
  PROSPECT_JOIN_FAST_SIGNUP,
  PROSPECT_STATIC_PROMPT,
  buildProspectDynamicContext,
  describeProspectEntry,
} from "@/agents/prospect/system-prompt";
import { VILLAGE_HOUSE_TENANT_ID } from "@/lib/constants";
import { handleFirstSessionInbound } from "@/lib/first-session/handle";
import {
  JOIN_NEXT_QUESTION,
  JOIN_WELCOME_BUBBLES,
  isJoinKeyword,
  parseJoinTrade,
} from "@/lib/first-session/join";

const CONV_ID = "conv-join-1";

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

beforeEach(() => {
  vi.clearAllMocks();
  mockFindUniqueConversation.mockResolvedValue({
    linkedProviderProfileId: null,
  });
  mockFindUniqueConvCtx.mockResolvedValue(null);
  mockCreateConvCtx.mockResolvedValue({});
  mockUpdateConvCtx.mockResolvedValue({});
  mockGetOrCreateDraft.mockResolvedValue({ id: "draft-1" });
  mockUpdateDraft.mockResolvedValue({ id: "draft-1" });
});

describe("JOIN keyword", () => {
  it("only matches a whole-message JOIN", () => {
    expect(isJoinKeyword("join")).toBe(true);
    expect(isJoinKeyword(" Join! ")).toBe(true);
    expect(isJoinKeyword("I want to join")).toBe(false);
    expect(isJoinKeyword("WASH")).toBe(false);
  });

  it("reads the trade from a free-text answer", () => {
    expect(parseJoinTrade("Pressure washing")).toBe("pressure_washing");
    expect(parseJoinTrade("power washing and gutters")).toBe(
      "pressure_washing",
    );
    expect(parseJoinTrade("I mow lawns")).toBe("lawn_care");
    expect(parseJoinTrade("mobile detailing")).toBe("auto_detailing");
    expect(parseJoinTrade("junk hauling")).toBe("junk_removal");
    expect(parseJoinTrade("window cleaning")).toBe("other");
    // The ad keyword, texted as a trade answer.
    expect(parseJoinTrade("Wash!")).toBe("pressure_washing");
    expect(parseJoinTrade("MOW")).toBe("lawn_care");
  });

  it("understands the other words people use for each trade", () => {
    for (const t of [
      "Power washing",
      "softwash",
      "house washing",
      "driveway cleaning",
      "roof cleaning",
    ]) {
      expect(parseJoinTrade(t), t).toBe("pressure_washing");
    }
    for (const t of [
      "landscaping",
      "mowing",
      "yard work",
      "pine straw",
      "hedge trimming",
    ]) {
      expect(parseJoinTrade(t), t).toBe("lawn_care");
    }
    for (const t of [
      "mobile car wash",
      "ceramic coating",
      "auto detailing",
      "car detail",
    ]) {
      expect(parseJoinTrade(t), t).toBe("auto_detailing");
    }
    for (const t of ["Gutter cleaning", "gutters", "downspouts", "gutter guards"]) {
      expect(parseJoinTrade(t), t).toBe("gutter_cleaning");
    }
    for (const t of [
      "House cleaning",
      "residential cleaning",
      "maid service",
      "deep cleans and move out cleaning",
      "Airbnb turnovers",
      "I'm a cleaner",
    ]) {
      expect(parseJoinTrade(t), t).toBe("house_cleaning");
    }
    for (const t of [
      "cleanouts",
      "hauling",
      "debris removal",
      "estate cleanouts",
    ]) {
      expect(parseJoinTrade(t), t).toBe("junk_removal");
    }
  });

  it("welcomes them in two bubbles, asks the trade, and keeps JOIN for attribution", async () => {
    const result = await handleFirstSessionInbound(input("JOIN"));
    expect(result).toEqual({
      action: "script",
      text: JOIN_WELCOME_BUBBLES.join("\n"),
      bubbles: ["Welcome to Village! :)", "What kind of work do you do?"],
      // Signup keyword: process-inbound hearts the JOIN text.
      heart: true,
    });
    expect(factsWritten()).toMatchObject({
      __first_session: "awaiting_join_trade",
      __first_session_ad_keyword: "JOIN",
      __first_session_join: true,
    });
    expect(mockTrack).toHaveBeenCalledWith(CONV_ID, "first_text_received", {
      ad_keyword: "JOIN",
    });
  });

  it("answers the trade with a trade line, seeds the service, and waits for the business name", async () => {
    mockFindUniqueConvCtx.mockResolvedValue({
      collectedFacts: {
        __first_session: "awaiting_join_trade",
        __first_session_join: true,
      },
    });
    const result = await handleFirstSessionInbound(input("Pressure washing"));
    expect(result.action).toBe("script");
    const bubbles = (result as { bubbles: string[] }).bubbles;
    expect(bubbles).toHaveLength(3);
    expect(bubbles[1]).toContain(
      "built by people who have run pressure washing businesses",
    );
    expect(bubbles[0]).toContain("pollen off a driveway");
    expect(bubbles[2]).toBe(JOIN_NEXT_QUESTION);
    expect(bubbles.join(" ")).not.toMatch(/how your days/i);
    expect(mockUpdateDraft).toHaveBeenCalledWith(
      { id: "draft-1" },
      { services: ["Pressure washing"] },
    );
    expect(factsWritten()).toMatchObject({
      __first_session: "awaiting_join_business",
    });
  });

  it("makes no founder claim for trades the founders didn't do", async () => {
    mockFindUniqueConvCtx.mockResolvedValue({
      collectedFacts: {
        __first_session: "awaiting_join_trade",
        __first_session_join: true,
      },
    });
    const result = await handleFirstSessionInbound(input("auto detailing"));
    const text = (result as { bubbles: string[] }).bubbles.join(" ");
    expect(text).not.toMatch(/built by people/i);
  });

  it("says setup is free with no card before asking the business name", () => {
    expect(JOIN_NEXT_QUESTION).toContain("It's free to set up, no credit card needed.");
    expect(JOIN_NEXT_QUESTION).toMatch(/What's your business called\?$/);
  });

  it.each([
    "how much does this cost?",
    "what is this",
    "who is this",
    "I need my driveway pressure washed",
    "hi",
    "We do a little bit of everything around the house, fences, gutters, painting, some drywall, honestly whatever people call about",
  ])("hands an off-script reply (%s) to the agent and saves no service", async (body) => {
    mockFindUniqueConvCtx.mockResolvedValue({
      collectedFacts: {
        __first_session: "awaiting_join_trade",
        __first_session_join: true,
      },
    });
    const result = await handleFirstSessionInbound(input(body));
    expect(result).toEqual({ action: "prospect" });
    expect(mockUpdateDraft).not.toHaveBeenCalled();
    expect(factsWritten()).toMatchObject({ __first_session: "prospect" });
    expect(mockTrack).toHaveBeenCalledWith(CONV_ID, "join_trade_unclear", {});
  });

  it("still scripts a trade named in a sentence", async () => {
    mockFindUniqueConvCtx.mockResolvedValue({
      collectedFacts: {
        __first_session: "awaiting_join_trade",
        __first_session_join: true,
      },
    });
    const result = await handleFirstSessionInbound(
      input("I mostly do power washing and some gutters"),
    );
    expect(result.action).toBe("script");
    expect(mockUpdateDraft).toHaveBeenCalledWith(
      { id: "draft-1" },
      { services: ["Pressure washing"] },
    );
  });

  it.each(["awaiting_role", "done"])(
    "starts JOIN from the %s state too",
    async (state) => {
      mockFindUniqueConvCtx.mockResolvedValue({
        collectedFacts: { __first_session: state },
      });
      const result = await handleFirstSessionInbound(input("JOIN"));
      expect(result).toMatchObject({ action: "script", bubbles: JOIN_WELCOME_BUBBLES });
      expect(factsWritten()).toMatchObject({
        __first_session: "awaiting_join_trade",
        __first_session_join: true,
      });
    },
  );

  it.each([
    ["gutter cleaning", "Gutter cleaning", "leaves out of a gutter"],
    ["house cleaning", "House cleaning", "spotless kitchen"],
  ])("has its own reply for %s", async (body, service, line) => {
    mockFindUniqueConvCtx.mockResolvedValue({
      collectedFacts: {
        __first_session: "awaiting_join_trade",
        __first_session_join: true,
      },
    });
    const result = await handleFirstSessionInbound(input(body));
    const bubbles = (result as { bubbles: string[] }).bubbles;
    expect(bubbles[0]).toContain(line);
    expect(bubbles.join(" ")).not.toMatch(/built by people/i);
    expect(bubbles[2]).toBe(JOIN_NEXT_QUESTION);
    expect(mockUpdateDraft).toHaveBeenCalledWith(
      { id: "draft-1" },
      { services: [service] },
    );
  });

  it("keeps an unknown trade in their own words", async () => {
    mockFindUniqueConvCtx.mockResolvedValue({
      collectedFacts: {
        __first_session: "awaiting_join_trade",
        __first_session_join: true,
      },
    });
    await handleFirstSessionInbound(input("  window   cleaning "));
    expect(mockUpdateDraft).toHaveBeenCalledWith(
      { id: "draft-1" },
      { services: ["Window cleaning"] },
    );
  });
});

describe("prospect fast signup context", () => {
  const draft = {
    firstName: null,
    lastName: null,
    businessName: null,
    email: null,
    serviceArea: null,
    services: [],
    homeBaseAddress: null,
    googlePlaceId: null,
    signupLinkSentAt: null,
    claimedAt: null,
  } as never;
  const progress = { sampleQuoteCount: 0, customerCount: 0, routePlanCount: 0 };
  const join = { join: true, adKeyword: "JOIN", sawCards: false };

  it("adds the fast-signup block for JOIN until the link is sent", () => {
    expect(
      buildProspectDynamicContext("sms" as never, draft, progress, {
        entry: join,
      }),
    ).toContain(PROSPECT_JOIN_FAST_SIGNUP);
    expect(
      buildProspectDynamicContext("sms" as never, draft, progress),
    ).not.toContain("Fast signup");
    const sent = {
      ...(draft as object),
      signupLinkSentAt: new Date(),
    } as never;
    expect(
      buildProspectDynamicContext("sms" as never, sent, progress, {
        entry: join,
      }),
    ).not.toContain("Fast signup");
  });

  it("teaches tapbacks only when the turn can send one", () => {
    expect(
      buildProspectDynamicContext("sms" as never, draft, progress, { tapbacks: true }),
    ).toContain("TAPBACK: love");
    expect(buildProspectDynamicContext("sms" as never, draft, progress)).not.toContain(
      "TAPBACK:",
    );
    expect(
      buildProspectDynamicContext("email" as never, draft, progress, { tapbacks: true }),
    ).not.toContain("TAPBACK:");
  });

  it("doesn't assume the trade was given, so an off-script reply still gets signed up", () => {
    expect(PROSPECT_JOIN_FAST_SIGNUP).toContain("what kind of work they do");
    expect(PROSPECT_JOIN_FAST_SIGNUP).not.toMatch(/already told you their trade/);
    expect(PROSPECT_JOIN_FAST_SIGNUP).toMatch(/free, no credit card/);
  });

  it("tells the agent which scripted texts they already got", () => {
    const joined = buildProspectDynamicContext("sms" as never, draft, progress, {
      entry: join,
    });
    expect(joined).toContain("## How this thread started");
    expect(joined).toContain("They texted JOIN");
    expect(describeProspectEntry({ join: false, adKeyword: "WASH", sawCards: true })).toBe(
      "They texted WASH from a Village ad, then got swipe-through cards showing what Village does and an offer to draft a sample quote with their business name on it (nothing goes to a customer).",
    );
    expect(
      describeProspectEntry({ join: false, adKeyword: null, sawCards: false }),
    ).toMatch(/^They said they run a home service .* a short text about what Village does/);
  });

  it("tells every prospect turn to pick up the thread and that setup is free", () => {
    expect(PROSPECT_STATIC_PROMPT).toContain("## Picking up the thread");
    expect(PROSPECT_STATIC_PROMPT).toContain("Answer what they just said first");
    expect(PROSPECT_STATIC_PROMPT).toContain("free and needs no credit card");
    expect(PROSPECT_STATIC_PROMPT).toContain("switch_to_homeowner");
    expect(PROSPECT_STATIC_PROMPT).not.toMatch(/\u2014|\u2013/);
  });
});
