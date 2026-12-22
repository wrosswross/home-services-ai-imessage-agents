import { beforeEach, describe, expect, it, vi } from "vitest";

const mockFindUniqueConversation = vi.hoisted(() => vi.fn());
const mockFindUniqueConvCtx = vi.hoisted(() => vi.fn());
const mockUpdateConvCtx = vi.hoisted(() => vi.fn());
const mockCreateConvCtx = vi.hoisted(() => vi.fn());

const mockSupportsImessage = vi.hoisted(() => vi.fn());

vi.mock("@/lib/channels/blooio/v2-resources", () => ({
  blooioContactSupportsImessage: (...args: unknown[]) =>
    mockSupportsImessage(...args),
}));

const mockGetOrCreateDraft = vi.hoisted(() => vi.fn());
const mockUpdateDraft = vi.hoisted(() => vi.fn());
const mockTrack = vi.hoisted(() => vi.fn());

vi.mock("@/lib/prospect/draft", () => ({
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
import {
  FIRST_SESSION_FACT_KEY,
  FIRST_SESSION_FORK_QUESTION,
  FIRST_SESSION_NEED_WORK_SEED,
  FIRST_SESSION_OPTION_HOME_SERVICE,
  FIRST_SESSION_OPTION_NEED_WORK,
  FIRST_SESSION_POLL_TITLE,
  formatFirstSessionForkBubbles,
  formatFirstSessionForkOptions,
  formatFirstSessionForkSms,
  handleFirstSessionInbound,
  isFirstSessionCandidate,
} from "@/lib/first-session";
import { JOIN_WELCOME_BUBBLES, joinTradeBubbles } from "@/lib/first-session/join";
import {
  HOMEPAGE_PATH_OPTIONS,
  HOMEPAGE_PATH_TITLE,
  LEAD_FORM_WELCOME,
  homepagePathFallbackText,
} from "@/lib/first-session/lead-form";

const CONV_ID = "conv-first-session-1";

function houseInput(body: string) {
  return {
    conversationId: CONV_ID,
    mode: "homeowner_dm",
    tenantId: VILLAGE_HOUSE_TENANT_ID,
    scopedToProviderProfileId: null,
    body,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  mockSupportsImessage.mockResolvedValue(false);
  mockFindUniqueConversation.mockResolvedValue({
    linkedProviderProfileId: null,
  });
  mockFindUniqueConvCtx.mockResolvedValue(null);
  mockCreateConvCtx.mockResolvedValue({});
  mockUpdateConvCtx.mockResolvedValue({});
  mockGetOrCreateDraft.mockResolvedValue({ id: "draft-1" });
  mockUpdateDraft.mockResolvedValue({ id: "draft-1" });
  mockTrack.mockResolvedValue(undefined);
});

describe("handleFirstSessionInbound: ad keywords", () => {
  it("starts text setup with the trade filled in for a trade keyword", async () => {
    const result = await handleFirstSessionInbound({
      ...houseInput(" wash! "),
      senderPhone: "+14045550100",
      senderProtocol: "imessage",
    });

    const bubbles = [JOIN_WELCOME_BUBBLES[0], ...joinTradeBubbles("pressure_washing")];
    expect(result).toEqual({
      action: "script",
      text: bubbles.join("\n"),
      bubbles,
      heart: true,
    });
    expect(bubbles.at(-1)).toContain("What's your business called?");
    expect(mockCreateConvCtx).toHaveBeenCalledWith({
      data: expect.objectContaining({
        collectedFacts: {
          [FIRST_SESSION_FACT_KEY]: "awaiting_join_business",
          __first_session_ad_keyword: "WASH",
          __first_session_join: true,
        },
      }),
    });
    expect(mockUpdateDraft).toHaveBeenCalledWith(
      { id: "draft-1" },
      { services: ["Pressure washing"] },
    );
    expect(mockSupportsImessage).not.toHaveBeenCalled();
    expect(mockTrack).toHaveBeenCalledWith(CONV_ID, "first_text_received", {
      ad_keyword: "WASH",
    });
  });

  it("asks the trade for a keyword with no trade, keeping the keyword", async () => {
    const result = await handleFirstSessionInbound({
      ...houseInput("QUOTE"),
      senderPhone: "+14045550100",
    });

    expect(result).toEqual({
      action: "script",
      text: JOIN_WELCOME_BUBBLES.join("\n"),
      bubbles: JOIN_WELCOME_BUBBLES,
      heart: true,
    });
    expect(mockCreateConvCtx).toHaveBeenCalledWith({
      data: expect.objectContaining({
        collectedFacts: {
          [FIRST_SESSION_FACT_KEY]: "awaiting_join_trade",
          __first_session_ad_keyword: "QUOTE",
          __first_session_join: true,
        },
      }),
    });
    expect(mockUpdateDraft).not.toHaveBeenCalled();
  });

  it("treats a keyword inside a homeowner request as a homeowner request", async () => {
    const result = await handleFirstSessionInbound(
      houseInput("can you wash my driveway"),
    );

    expect(result).toEqual({
      action: "homeowner",
      leftover: "can you wash my driveway",
    });
    expect(mockTrack).toHaveBeenCalledWith(CONV_ID, "first_text_received", {
      ad_keyword: null,
    });
  });
});

describe("isFirstSessionCandidate", () => {
  it("skips groups, provider_dm, crew_dm, and non-house tenants", () => {
    expect(
      isFirstSessionCandidate({
        mode: "customer_group",
        tenantId: VILLAGE_HOUSE_TENANT_ID,
        scopedToProviderProfileId: null,
      }),
    ).toBe(false);
    expect(
      isFirstSessionCandidate({
        mode: "team_group",
        tenantId: VILLAGE_HOUSE_TENANT_ID,
        scopedToProviderProfileId: null,
      }),
    ).toBe(false);
    expect(
      isFirstSessionCandidate({
        mode: "provider_dm",
        tenantId: "tenant-1",
        scopedToProviderProfileId: null,
      }),
    ).toBe(false);
    expect(
      isFirstSessionCandidate({
        mode: "crew_dm",
        tenantId: "tenant-1",
        scopedToProviderProfileId: null,
      }),
    ).toBe(false);
    expect(
      isFirstSessionCandidate({
        mode: "homeowner_dm",
        tenantId: "tenant-1",
        scopedToProviderProfileId: null,
      }),
    ).toBe(false);
  });

  it("skips attributed leftover 1:1 with a scoped provider", () => {
    expect(
      isFirstSessionCandidate({
        mode: "homeowner_dm",
        tenantId: VILLAGE_HOUSE_TENANT_ID,
        scopedToProviderProfileId: "prov-1",
      }),
    ).toBe(false);
  });

  it("allows house-tenant homeowner_dm with no scoped provider", () => {
    expect(
      isFirstSessionCandidate({
        mode: "homeowner_dm",
        tenantId: VILLAGE_HOUSE_TENANT_ID,
        scopedToProviderProfileId: null,
      }),
    ).toBe(true);
  });
});

describe("handleFirstSessionInbound", () => {
  it("asks the fork on unknown first text and stores awaiting_role", async () => {
    const result = await handleFirstSessionInbound(
      houseInput("hey can you help"),
    );

    expect(result).toEqual({
      action: "script",
      text: formatFirstSessionForkSms(),
      bubbles: formatFirstSessionForkBubbles(),
    });
    expect(mockCreateConvCtx).toHaveBeenCalledWith({
      data: {
        conversationId: CONV_ID,
        collectedFacts: { [FIRST_SESSION_FACT_KEY]: "awaiting_role" },
        pendingAsks: [],
      },
    });
  });

  it("sends a business owner who picks 1 to the 'what would help most' list over SMS", async () => {
    mockFindUniqueConvCtx.mockResolvedValue({
      collectedFacts: { [FIRST_SESSION_FACT_KEY]: "awaiting_role" },
    });

    const result = await handleFirstSessionInbound(houseInput("1"));

    const choices = homepagePathFallbackText();
    expect(result).toEqual({
      action: "script",
      text: `${LEAD_FORM_WELCOME}\n${choices}`,
      bubbles: [LEAD_FORM_WELCOME, choices],
      heart: true,
    });
    expect(mockUpdateConvCtx).toHaveBeenCalledWith({
      where: { conversationId: CONV_ID },
      data: {
        collectedFacts: {
          [FIRST_SESSION_FACT_KEY]: "awaiting_path",
          __first_session_path_asked: true,
        },
      },
    });
  });

  it("sends every later text from a prospect to the prospect agent", async () => {
    mockFindUniqueConvCtx.mockResolvedValue({
      collectedFacts: { [FIRST_SESSION_FACT_KEY]: "prospect" },
    });

    const result = await handleFirstSessionInbound(
      houseInput("I need a quote for a mulch job"),
    );

    expect(result).toEqual({ action: "prospect" });
    expect(mockUpdateConvCtx).not.toHaveBeenCalled();
  });

  it("sends a Facebook lead's reply to the prospect agent (Village texted app or call first)", async () => {
    mockFindUniqueConvCtx.mockResolvedValue({
      collectedFacts: {
        [FIRST_SESSION_FACT_KEY]: "prospect",
        __first_session_ad_keyword: "META_LEAD",
        __first_session_meta_lead: { platform: "fb", adminAccountId: "acc-1", answers: [] },
      },
    });

    expect(await handleFirstSessionInbound(houseInput("call"))).toEqual({ action: "prospect" });
    expect(mockUpdateConvCtx).not.toHaveBeenCalled();
  });

  it("polls a business owner on iMessage with 'what would help most', not the carousel", async () => {
    mockFindUniqueConvCtx.mockResolvedValue({
      collectedFacts: { [FIRST_SESSION_FACT_KEY]: "awaiting_role" },
    });
    mockSupportsImessage.mockResolvedValue(true);

    const result = await handleFirstSessionInbound({
      ...houseInput("Yes I run home service"),
      senderPhone: "+14045550101",
    });

    expect(result).toEqual({
      action: "poll",
      intro: LEAD_FORM_WELCOME,
      title: HOMEPAGE_PATH_TITLE,
      options: HOMEPAGE_PATH_OPTIONS.map((o) => o.label),
      fallbackText: homepagePathFallbackText(),
    });
  });

  it("marks done and falls through to homeowner intake on 2", async () => {
    mockFindUniqueConvCtx.mockResolvedValue({
      collectedFacts: { [FIRST_SESSION_FACT_KEY]: "awaiting_role" },
    });

    const result = await handleFirstSessionInbound(houseInput("2"));

    expect(result).toEqual({
      action: "homeowner",
      leftover: FIRST_SESSION_NEED_WORK_SEED,
    });
    expect(mockUpdateConvCtx).toHaveBeenCalledWith({
      where: { conversationId: CONV_ID },
      data: { collectedFacts: { [FIRST_SESSION_FACT_KEY]: "done" } },
    });
  });

  it("keeps leftover work details after a No choice", async () => {
    mockFindUniqueConvCtx.mockResolvedValue({
      collectedFacts: { [FIRST_SESSION_FACT_KEY]: "awaiting_role" },
    });

    const result = await handleFirstSessionInbound(
      houseInput("2 I need my lawn mowed Saturday"),
    );

    expect(result).toEqual({
      action: "homeowner",
      leftover: "I need my lawn mowed Saturday",
    });
  });

  it("re-asks the same question once when the answer is ambiguous", async () => {
    mockFindUniqueConvCtx.mockResolvedValue({
      collectedFacts: { [FIRST_SESSION_FACT_KEY]: "awaiting_role" },
    });

    const result = await handleFirstSessionInbound(houseInput("maybe"));

    expect(result).toEqual({
      action: "script",
      text: formatFirstSessionForkSms(),
      bubbles: formatFirstSessionForkBubbles(),
    });
    // Only the re-asked flag; the state stays awaiting_role.
    const written = (
      mockUpdateConvCtx.mock.calls[0]![0] as {
        data: { collectedFacts: Record<string, unknown> };
      }
    ).data.collectedFacts;
    expect(written).toMatchObject({
      [FIRST_SESSION_FACT_KEY]: "awaiting_role",
      __first_session_role_reasked: true,
    });
  });

  it("returns a native poll when the sender can receive iMessage", async () => {
    mockSupportsImessage.mockResolvedValue(true);

    const result = await handleFirstSessionInbound({
      ...houseInput("hey can you help"),
      senderPhone: "+14045550101",
    });

    expect(result).toEqual({
      action: "poll",
      intro: FIRST_SESSION_FORK_QUESTION,
      title: FIRST_SESSION_POLL_TITLE,
      fallbackText: formatFirstSessionForkOptions(),
      options: [
        FIRST_SESSION_OPTION_HOME_SERVICE,
        FIRST_SESSION_OPTION_NEED_WORK,
      ],
    });
    expect(mockSupportsImessage).toHaveBeenCalledWith("+14045550101");
  });

  it("skips when a provider is already linked on the conversation", async () => {
    mockFindUniqueConversation.mockResolvedValue({
      linkedProviderProfileId: "prov-linked",
    });

    const result = await handleFirstSessionInbound(houseInput("hello"));

    expect(result).toEqual({ action: "skip" });
    expect(mockCreateConvCtx).not.toHaveBeenCalled();
  });

  it("skips once first-session is done", async () => {
    mockFindUniqueConvCtx.mockResolvedValue({
      collectedFacts: { [FIRST_SESSION_FACT_KEY]: "done" },
    });

    const result = await handleFirstSessionInbound(
      houseInput("can you find a plumber"),
    );

    expect(result).toEqual({ action: "skip" });
  });
});

describe("handleFirstSessionInbound: homepage lead form text", () => {
  it("answers the homepage text with the form link instead of the general pitch", async () => {
    const result = await handleFirstSessionInbound(
      houseInput(
        "Hi Village, I run a home service business and want my free lead form.",
      ),
    );
    expect(result).toMatchObject({ action: "script", heart: true });
    if (result.action !== "script") throw new Error("expected script");
    expect(result.bubbles?.[0]).toContain("former home service owners");
    expect(result.text).toContain("/lead-form");
    expect(result.text).not.toContain("—");
    expect(mockTrack).toHaveBeenCalledWith(CONV_ID, "first_text_received", {
      ad_keyword: "LEAD_FORM",
    });
    // Their next text goes to the prospect agent.
    const update =
      mockCreateConvCtx.mock.calls[0]?.[0] ??
      mockUpdateConvCtx.mock.calls[0]?.[0];
    expect(JSON.stringify(update)).toContain("prospect");
    // ...and the agent is told they came for the form.
    expect(JSON.stringify(update)).toContain('"__first_session_ad_keyword":"LEAD_FORM"');
  });

  it("still sends a homeowner asking about a form to the homeowner path", async () => {
    const result = await handleFirstSessionInbound(
      houseInput("I need my gutters cleaned"),
    );
    expect(result.action).toBe("homeowner");
  });
});

describe("handleFirstSessionInbound: homepage learn more text", () => {
  it("asks what would help most as a numbered text when there is no iMessage", async () => {
    const result = await handleFirstSessionInbound(
      houseInput("Hey Village, I run a service business and want to learn more."),
    );
    if (result.action !== "script") throw new Error("expected script");
    expect(result.bubbles?.[0]).toContain("former home service owners");
    expect(result.text).toContain("1. Answer leads in under a minute");
    expect(result.text).toContain("4. Get exit ready");
    expect(result.text).toContain("5. Just curious, want to chat");
    expect(result.text).not.toContain("—");
    expect(mockTrack).toHaveBeenCalledWith(CONV_ID, "first_text_received", { ad_keyword: "LEARN_MORE" });
    // One event per first text, not an untagged copy as well.
    expect(
      mockTrack.mock.calls.filter((call) => call[1] === "first_text_received"),
    ).toHaveLength(1);
  });

  it("sends a five-option poll on iMessage", async () => {
    mockSupportsImessage.mockResolvedValue(true);
    const result = await handleFirstSessionInbound({
      ...houseInput("Hey Village, I run a service business and want to learn more."),
      senderPhone: "+14045550142",
    });
    if (result.action !== "poll") throw new Error("expected poll");
    expect(result.options).toHaveLength(5);
    expect(result.intro).toContain("former home service owners");
    expect(result.title).toBe("What would help most right now?");
  });
});

describe("handleFirstSessionInbound: homepage poll picks", () => {
  const atPath = () =>
    mockFindUniqueConvCtx.mockResolvedValue({
      collectedFacts: { [FIRST_SESSION_FACT_KEY]: "awaiting_path" },
    });

  it("answers a poll vote for the lead form with the form link", async () => {
    atPath();
    const result = await handleFirstSessionInbound(houseInput("Answer leads in under a minute"));
    if (result.action !== "script") throw new Error("expected script");
    expect(result.text).toContain("/lead-form");
  });

  it("answers a number for Claude with the connector link", async () => {
    atPath();
    const result = await handleFirstSessionInbound(houseInput("2"));
    if (result.action !== "script") throw new Error("expected script");
    expect(result.text).toContain("https://village.example.com/claude");
  });

  it("hands anything else to the prospect agent", async () => {
    atPath();
    const result = await handleFirstSessionInbound(houseInput("How much does it cost?"));
    expect(result.action).toBe("prospect");
  });

  it("reads iMessage's text copy of a vote as the pick", async () => {
    atPath();
    const result = await handleFirstSessionInbound(
      houseInput('Voted "Answer leads in under a minute" in What would help most right now?'),
    );
    if (result.action !== "script") throw new Error("expected script");
    expect(result.text).toContain("/lead-form");
    expect(mockTrack).toHaveBeenCalledWith(CONV_ID, "homepage_path_picked", { path: "leads" });
  });

  it("sends Claude's directory link and keeps the thread going with a question", async () => {
    atPath();
    const result = await handleFirstSessionInbound(houseInput("2"));
    if (result.action !== "script") throw new Error("expected script");
    expect(result.text).toContain("Tap Connect");
    expect(result.text).toMatch(/\?$/);
  });

  it("absorbs later re-votes instead of answering each one", async () => {
    mockFindUniqueConvCtx.mockResolvedValue({
      collectedFacts: { [FIRST_SESSION_FACT_KEY]: "prospect" },
    });
    for (const body of [
      "Voted in What would help most right now?: Answer leads in under a minute, Use Village inside Claude",
      "Get organized: quotes, schedule, crew",
    ]) {
      const result = await handleFirstSessionInbound(houseInput(body));
      expect(result).toEqual({ action: "absorb" });
    }
    const real = await handleFirstSessionInbound(houseInput("Shine Up"));
    expect(real.action).toBe("prospect");
  });
});

describe("handleFirstSessionInbound: group text with Avery", () => {
  const atState = (state: string) =>
    mockFindUniqueConvCtx.mockResolvedValue({
      collectedFacts: { [FIRST_SESSION_FACT_KEY]: state },
    });
  const wroteState = (state: string) =>
    expect(mockUpdateConvCtx).toHaveBeenCalledWith({
      where: { conversationId: CONV_ID },
      data: { collectedFacts: { [FIRST_SESSION_FACT_KEY]: state } },
    });

  it("option 4 asks for the business and waits for the answer", async () => {
    atState("awaiting_path");
    const result = await handleFirstSessionInbound({
      ...houseInput("Get exit ready"),
      senderPhone: "+14045550142",
    });
    expect(result).toEqual({
      action: "script",
      text: "Avery, our founder, does exit readiness checks himself. He ran a landscaping business for ten years before starting Village. What's your business called, and what kind of work do you do?",
    });
    wroteState("awaiting_exit_details");
  });

  it("the exit answer opens the group with an intro built from it", async () => {
    atState("awaiting_exit_details");
    const result = await handleFirstSessionInbound({
      ...houseInput("Clearwater Pro Wash, pressure washing"),
      senderPhone: "+14045550142",
    });
    expect(result).toEqual({
      action: "founder_group",
      path: "exit",
      text: "Thanks! Starting a group text with you and Avery now.",
      intro:
        "Hi! Meet Avery Hollis, Village's founder. Avery, this is the owner of Clearwater Pro Wash, a pressure washing business. They'd like to talk about getting exit ready. I'll let you two take it from here.",
      answer: "Clearwater Pro Wash, pressure washing",
    });
    wroteState("prospect");
  });

  it("option 5 offers the group text", async () => {
    atState("awaiting_path");
    const result = await handleFirstSessionInbound(houseInput("5"));
    expect(result).toEqual({
      action: "script",
      text: "Love that. Want me to start a group text with you and Avery, our founder? Or ask me anything here.",
    });
    wroteState("awaiting_chat_yes");
  });

  it.each(["YES", "yes!", "Yeah", "sure", "ok", "y", "yep", "\u{1F44D}"])(
    "%s after option 5 opens the group",
    async (reply) => {
      atState("awaiting_chat_yes");
      const result = await handleFirstSessionInbound(houseInput(reply));
      expect(result).toEqual({
        action: "founder_group",
        path: "chat",
        text: "Starting a group text with you and Avery now.",
        intro:
          "Hi! Meet Avery Hollis, Village's founder. Avery, they texted in from village.example.com and wanted to chat. I'll let you two take it from here.",
        answer: null,
      });
      wroteState("prospect");
    },
  );

  it("anything but yes after option 5 goes to the prospect agent", async () => {
    atState("awaiting_chat_yes");
    const result = await handleFirstSessionInbound(houseInput("What does it cost?"));
    expect(result).toEqual({ action: "prospect" });
    wroteState("prospect");
  });

  it("a second yes after the group opened goes to the prospect agent, not a second group", async () => {
    atState("awaiting_chat_yes");
    const first = await handleFirstSessionInbound(houseInput("yes"));
    expect(first.action).toBe("founder_group");
    atState("prospect");
    const second = await handleFirstSessionInbound(houseInput("yes"));
    expect(second).toEqual({ action: "prospect" });
  });
});
