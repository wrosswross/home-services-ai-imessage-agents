import { describe, it, expect, vi, beforeEach } from "vitest";

// Typed with the event parameter so `mock.calls[n][0]` is inspectable; a
// zero-arg vi.fn() gives calls the tuple type `[]` and every assertion below
// fails to compile.
const mockInngestSend = vi.hoisted(() =>
  vi.fn(async (_event: { name: string; data: Record<string, unknown> }) => ({
    ids: ["evt-1"],
  })),
);
const mockSyncProviderTurnToTask = vi.hoisted(() =>
  vi.fn(async () => undefined),
);
const mockConversationUpdate = vi.hoisted(() => vi.fn(async () => ({})));
const mockContextFind = vi.hoisted(() =>
  vi.fn(async (_args: unknown): Promise<{ collectedFacts: unknown } | null> => null),
);

vi.mock("@/lib/inngest", () => ({
  inngest: { send: mockInngestSend },
}));

vi.mock("@/lib/inbox/task-sync", () => ({
  syncProviderTurnToTask: mockSyncProviderTurnToTask,
}));

const mockLinkedProvider = vi.hoisted(() => vi.fn(async (_id: string): Promise<string | null> => null));
vi.mock("@/lib/tools/homeowner/provider-link", () => ({
  loadLinkedProviderProfileId: mockLinkedProvider,
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    conversation: { update: mockConversationUpdate },
    conversationContext: { findUnique: mockContextFind },
  },
}));

import {
  EXTRACT_EXCLUDED_MODES,
  finalizeTurn,
  resolveCustomerActorIdForTurn,
  resolveExtractionPerspective,
} from "@/lib/agents/finalize-turn";

beforeEach(() => {
  vi.clearAllMocks();
});

describe("finalizeTurn exclusions", () => {
  it("excludes crew_dm, parent_dm, and team_group from extracts", () => {
    expect(EXTRACT_EXCLUDED_MODES.has("crew_dm")).toBe(true);
    expect(EXTRACT_EXCLUDED_MODES.has("parent_dm")).toBe(true);
    expect(EXTRACT_EXCLUDED_MODES.has("team_group")).toBe(true);
    expect(EXTRACT_EXCLUDED_MODES.has("homeowner_dm")).toBe(false);
    expect(EXTRACT_EXCLUDED_MODES.has("provider_dm")).toBe(false);
    expect(EXTRACT_EXCLUDED_MODES.has("customer_group")).toBe(false);
  });
});

describe("resolveCustomerActorIdForTurn", () => {
  it("uses actorId for homeowner_dm and homeowner in customer_group", () => {
    expect(
      resolveCustomerActorIdForTurn({
        mode: "homeowner_dm",
        actorId: "cust-1",
        role: "homeowner",
      }),
    ).toBe("cust-1");

    expect(
      resolveCustomerActorIdForTurn({
        mode: "customer_group",
        actorId: "cust-1",
        role: "homeowner",
        participants: [],
      }),
    ).toBe("cust-1");
  });

  it("finds homeowner participant when provider speaks in customer_group", () => {
    expect(
      resolveCustomerActorIdForTurn({
        mode: "customer_group",
        actorId: "prov-1",
        role: "provider",
        participants: [
          { actorId: "prov-1", role: "provider" },
          { actorId: "cust-9", role: "homeowner", name: "Karen" },
        ],
      }),
    ).toBe("cust-9");
  });
});

describe("resolveExtractionPerspective", () => {
  it("marks provider_dm and provider-in-group as provider", () => {
    expect(resolveExtractionPerspective({ mode: "provider_dm" })).toBe("provider");
    expect(
      resolveExtractionPerspective({ mode: "customer_group", role: "provider" }),
    ).toBe("provider");
    expect(
      resolveExtractionPerspective({ mode: "homeowner_dm", role: "homeowner" }),
    ).toBe("customer");
  });
});

describe("finalizeTurn", () => {
  it("email homeowner turn queues commitment + memory extract", async () => {
    await finalizeTurn({
      conversationId: "conv-email-1",
      tenantId: "tenant-1",
      mode: "homeowner_dm",
      channel: "email",
      actorId: "actor-ho",
      role: "homeowner",
      inboundBody: "Can we do Thursday?",
      replyBody: "Thursday works. I'll confirm with the crew.",
      inboundMessageId: "msg-in-1",
      outboundMessageId: "msg-out-1",
      lastInboundAt: new Date("2026-08-10T12:00:00.000Z"),
    });

    expect(mockConversationUpdate).toHaveBeenCalled();
    const names = mockInngestSend.mock.calls.map(
      (call) => (call[0] as { name: string }).name,
    );
    expect(names).toContain("comms/commitments.extract");
    expect(names).toContain("comms/memory.extract");

    const commitment = mockInngestSend.mock.calls
      .map((call) => call[0] as { name: string; data: Record<string, unknown> })
      .find((e) => e.name === "comms/commitments.extract")!;
    expect(commitment.data).toMatchObject({
      channel: "email",
      mode: "homeowner_dm",
      customerActorId: "actor-ho",
    });
  });

  it("customer_group turn emits memory.extract with actual mode", async () => {
    await finalizeTurn({
      conversationId: "conv-group-1",
      tenantId: "tenant-1",
      mode: "customer_group",
      channel: "sms",
      actorId: "actor-ho",
      role: "homeowner",
      participants: [
        { actorId: "actor-ho", role: "homeowner", name: "Karen" },
        { actorId: "actor-prov", role: "provider" },
      ],
      inboundBody: "Gate code is 4421",
      replyBody: "Got it, thanks Karen.",
      inboundMessageId: "msg-g-1",
      inboundMessageSid: "sid-g-1",
    });

    const memory = mockInngestSend.mock.calls
      .map((call) => call[0] as { name: string; data: Record<string, unknown> })
      .find((e) => e.name === "comms/memory.extract")!;
    expect(memory.data).toMatchObject({
      mode: "customer_group",
      perspective: "customer",
      channel: "sms",
    });
    expect(mockSyncProviderTurnToTask).not.toHaveBeenCalled();
  });

  it("does not emit extracts for crew_dm", async () => {
    await finalizeTurn({
      conversationId: "conv-crew",
      tenantId: "tenant-1",
      mode: "crew_dm",
      channel: "sms",
      actorId: "actor-crew",
      role: "crew",
      inboundBody: "Done with the driveway",
      replyBody: "Thanks.",
      inboundMessageId: "msg-c-1",
    });

    expect(mockInngestSend).not.toHaveBeenCalled();
  });

  it("syncs provider task only for provider_dm with a reply", async () => {
    await finalizeTurn({
      conversationId: "conv-p",
      tenantId: "tenant-1",
      mode: "provider_dm",
      channel: "sms",
      actorId: "actor-p",
      role: "provider",
      inboundBody: "Log $40 gas",
      replyBody: "Logged.",
      inboundMessageId: "msg-p-1",
      outboundMessageId: "msg-p-out",
      inboundMessageSid: "sid-p-1",
      toolCalls: [],
    });

    expect(mockSyncProviderTurnToTask).toHaveBeenCalledWith(
      expect.objectContaining({
        inboundMessageSid: "sid-p-1",
        outboundBody: "Logged.",
      }),
    );
  });
});

describe("finalizeTurn lead activity", () => {
  const base = {
    conversationId: "conv-1",
    tenantId: "tenant-1",
    channel: "sms" as const,
    inboundMessageId: "in-1",
    inboundMessageSid: "sid-1",
    lastInboundAt: new Date("2026-11-27T15:00:00.000Z"),
  };

  it("reports the customer's text and Vinny's reply, in order, in one event", async () => {
    await finalizeTurn({
      ...base,
      mode: "homeowner_dm",
      actorId: "cust-1",
      role: "homeowner",
      inboundBody: "How much for a roof wash?",
      replyBody: "Hi Chris, it's Ridgeline. Can you send a photo of the roof?",
      outboundMessageId: "out-1",
    });
    const lead = mockInngestSend.mock.calls.map((c) => c[0]).find((e) => e.name === "comms/lead.activity");
    expect(lead?.data).toEqual({
      tenantId: "tenant-1",
      customerActorId: "cust-1",
      items: [
        { direction: "inbound", text: "How much for a roof wash?", at: "2026-11-27T15:00:00.000Z", key: "in:sid-1" },
        {
          direction: "outbound",
          by: "vinny",
          text: "Hi Chris, it's Ridgeline. Can you send a photo of the roof?",
          at: "2026-11-27T15:00:01.000Z",
          key: "reply:out-1",
        },
      ],
    });
  });

  it("counts the owner's own text in a customer group as an owner reply", async () => {
    await finalizeTurn({
      ...base,
      mode: "customer_group",
      actorId: "prov-1",
      role: "provider",
      participants: [
        { actorId: "prov-1", role: "provider" },
        { actorId: "cust-9", role: "homeowner" },
      ],
      inboundBody: "I can come Tuesday",
      replyBody: null,
    });
    const lead = mockInngestSend.mock.calls.map((c) => c[0]).find((e) => e.name === "comms/lead.activity");
    expect(lead?.data).toMatchObject({
      customerActorId: "cust-9",
      items: [{ direction: "outbound", by: "owner", text: "I can come Tuesday" }],
    });
  });

  it("records a shared-number reply on the linked business's lead, not the house tenant", async () => {
    mockLinkedProvider.mockResolvedValueOnce("provider-7");
    await finalizeTurn({
      ...base,
      tenantId: "00000000-0000-0000-0000-000000000000",
      mode: "homeowner_dm",
      actorId: "cust-1",
      role: "homeowner",
      inboundBody: "Still thinking, can you do Friday?",
      replyBody: null,
    });
    expect(mockLinkedProvider).toHaveBeenCalledWith("conv-1");
    const lead = mockInngestSend.mock.calls.map((c) => c[0]).find((e) => e.name === "comms/lead.activity");
    expect(lead?.data).toMatchObject({
      tenantId: "provider-7",
      customerActorId: "cust-1",
      items: [{ direction: "inbound", text: "Still thinking, can you do Friday?" }],
    });
  });

  it("puts a Village ad lead's texts on the copy of their lead on Avery's board", async () => {
    mockContextFind.mockResolvedValueOnce({
      collectedFacts: {
        __first_session_meta_lead: {
          platform: "fb",
          adminAccountId: "acct-1",
          answers: [],
          mirrorProviderProfileId: "provider-will",
        },
      },
    });
    await finalizeTurn({
      ...base,
      tenantId: "00000000-0000-0000-0000-000000000000",
      mode: "homeowner_dm",
      actorId: "cust-1",
      role: "homeowner",
      inboundBody: "A call would help",
      replyBody: "Great. What time works for Avery to call you?",
      outboundMessageId: "out-2",
    });
    const lead = mockInngestSend.mock.calls.map((c) => c[0]).find((e) => e.name === "comms/lead.activity");
    expect(lead?.data).toMatchObject({
      tenantId: "provider-will",
      customerActorId: "cust-1",
      items: [
        { direction: "inbound", text: "A call would help" },
        { direction: "outbound", by: "vinny", text: "Great. What time works for Avery to call you?" },
      ],
    });
  });

  it("skips the owner's own thread and an unlinked shared-number intake thread", async () => {
    await finalizeTurn({ ...base, mode: "provider_dm", actorId: "prov-1", role: "provider", inboundBody: "hi", replyBody: "hey" });
    await finalizeTurn({
      ...base,
      tenantId: "00000000-0000-0000-0000-000000000000",
      mode: "homeowner_dm",
      actorId: "cust-1",
      role: "homeowner",
      inboundBody: "hi",
      replyBody: "hey",
    });
    expect(mockInngestSend.mock.calls.some((c) => c[0].name === "comms/lead.activity")).toBe(false);
  });
});
