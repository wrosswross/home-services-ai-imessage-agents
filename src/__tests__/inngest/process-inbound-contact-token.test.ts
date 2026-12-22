// Focused tests for the contact token ("Contact" button) flow inside
// processInboundSms. Tests verify that VILLAGE-<token> prefixes are detected,
// validated, stripped, and that the conversation is linked to the provider.

import { describe, it, expect, vi, beforeEach } from "vitest";
vi.mock("@/lib/gateway/deps", async () =>
  (await import("@/__tests__/helpers/gateway-memory")).gatewayDepsModuleMock(),
);

vi.mock("@/lib/prisma", () => ({
  prisma: {
    message: { findFirst: vi.fn(), create: vi.fn() },
    conversation: { update: vi.fn() },
    conversationNeed: { findFirst: vi.fn().mockResolvedValue(null), update: vi.fn() },
    conversationContext: { findUnique: vi.fn().mockResolvedValue(null), update: vi.fn() },
    conversationEvent: { create: vi.fn() },
    actor: { findFirst: vi.fn(), findUnique: vi.fn() },
  },
}));

vi.mock("@/lib/resolver", () => ({
  resolveContext: vi.fn(),
}));

vi.mock("@/lib/channels/blooio/adapter", () => ({
  blooioAdapter: { send: vi.fn(), drain: vi.fn() },
}));

vi.mock("@/lib/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

vi.mock("@/lib/contact-token", () => ({
  verifyContactToken: vi.fn(),
}));

vi.mock("@/lib/provider/provider-data", () => ({
  getProviderPublicContact: vi.fn().mockResolvedValue({
    businessName: "AcmePlumbing",
    ownerFirstName: "Joe",
    bookingUrl: null,
    phone: null,
    email: null,
  }),
}));

vi.mock("@/agents/homeowner/run", () => ({
  runHomeownerAgent: vi.fn(),
}));

vi.mock("@/agents/provider/run", () => ({
  runProviderAgent: vi.fn(),
}));

vi.mock("@/agents/customer-group/run", () => ({
  runCustomerGroupAgent: vi.fn(),
}));

vi.mock("@/agents/team-group/run", () => ({
  runTeamGroupAgent: vi.fn(),
}));

vi.mock("@/agents/parent/run", () => ({
  runParentAgent: vi.fn(),
}));

vi.mock("@/lib/group/setup", () => ({
  getGroupSetupState: vi.fn().mockResolvedValue("done"),
  isGroupSetupNeeded: vi.fn().mockResolvedValue(false),
  beginGroupSetup: vi.fn().mockResolvedValue(undefined),
  markGroupSetupDone: vi.fn().mockResolvedValue(undefined),
  handleGroupSetupAnswer: vi.fn().mockResolvedValue({ text: "Got it.", toolCalls: [] }),
}));

vi.mock("@/lib/channels/blooio/client", () => ({
  startTypingPulse: vi.fn(() => () => {}),
  blooioStopTyping: vi.fn().mockResolvedValue(undefined),
  blooioMarkAsRead: vi.fn().mockResolvedValue(undefined),
  blooioChatIdFromInbound: vi.fn(
    ({ from, isGroup, groupId }: { from: string; isGroup?: boolean; groupId?: string | null }) =>
      isGroup && groupId ? groupId : from,
  ),
}));

vi.mock("@/lib/provider/notify-village", () => ({
  notifyVillage: vi.fn().mockResolvedValue(undefined),
  shouldPushInboundToProvider: vi.fn(() => true),
}));

vi.mock("@/lib/inngest", () => ({
  inngest: {
    createFunction: vi.fn(
      (
        opts: { id: string },
        trigger: unknown,
        handler: (args: unknown) => unknown,
      ) => {
        const fn = Object.assign(
          (args: unknown) => handler(args),
          { opts, trigger, fn: handler },
        );
        return fn;
      },
    ),
    send: vi.fn(),
  },
}));

import { prisma } from "@/lib/prisma";
import { resolveContext } from "@/lib/resolver";
import { blooioAdapter } from "@/lib/channels/blooio/adapter";
import { verifyContactToken } from "@/lib/contact-token";
import { runHomeownerAgent } from "@/agents/homeowner/run";
import { logger } from "@/lib/logger";
import { processInboundSms } from "@/inngest/functions/process-inbound";

// ─── Helpers ─────────────────────────────────────────────────────────────────

const PROVIDER_PROFILE_ID = "ppid-aaaa-bbbb-cccc-dddddddddddd";

const BASE_EVENT = {
  data: {
    messageSid: "msg-contact-001",
    from: "+14045550101",
    to: "+14041000005",
    body: "VILLAGE-some-token-value",
    receivedAt: new Date().toISOString(),
  },
};

const CTX = Object.freeze({
  conversationId: "conv-contact-1",
  mode: "homeowner_dm" as const,
  channel: "sms" as const,
  tenantId: "tenant-1",
  actorId: "actor-homeowner-1",
  role: "homeowner" as const,
  participants: Object.freeze([
    { actorId: "actor-homeowner-1", role: "homeowner" as const, name: null },
  ]),
  scopedToProviderProfileId: null,
});

function makeStep() {
  return {
    run: vi.fn(async (_name: string, fn: () => unknown) => fn()),
  };
}

function getHandler() {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return (processInboundSms as any)["fn"] as (args: {
    event: typeof BASE_EVENT;
    step: ReturnType<typeof makeStep>;
  }) => Promise<unknown>;
}

beforeEach(() => {
  vi.clearAllMocks();

  vi.mocked(prisma.message.findFirst).mockResolvedValue(null);
  vi.mocked(prisma.message.create).mockResolvedValue({ id: "new-msg" } as never);
  vi.mocked(prisma.conversation.update).mockResolvedValue({} as never);
  vi.mocked(prisma.conversationEvent.create).mockResolvedValue({} as never);
  vi.mocked(prisma.actor.findFirst).mockResolvedValue(
    { firstName: "AcmePlumbing" } as never,
  );
  vi.mocked(prisma.actor.findUnique).mockResolvedValue(
    { firstName: "Jane" } as never,
  );

  vi.mocked(resolveContext).mockResolvedValue(CTX);
  vi.mocked(blooioAdapter.send).mockResolvedValue({
    messageSid: "outbound-sid",
    status: "accepted",
  });
  vi.mocked(runHomeownerAgent).mockResolvedValue({
    text: "Welcome! How can I help?",
    toolCalls: [],
  });

  // Default: invalid token (tests override for valid cases)
  vi.mocked(verifyContactToken).mockReturnValue(null);
});

// ─── Tests ───────────────────────────────────────────────────────────────────

describe("processInboundSms — contact token flow", () => {
  it("valid token → linkedProviderProfileId set on conversation", async () => {
    vi.mocked(verifyContactToken).mockReturnValue(PROVIDER_PROFILE_ID);

    const handler = getHandler();
    await handler({ event: BASE_EVENT, step: makeStep() });

    // conversation.update called for linking (and again for timestamps)
    const updateCalls = vi.mocked(prisma.conversation.update).mock.calls;
    const linkCall = updateCalls.find(
      (c) =>
        (c[0] as { data: { linkedProviderProfileId?: string } }).data
          .linkedProviderProfileId === PROVIDER_PROFILE_ID,
    );
    expect(linkCall).toBeDefined();
  });

  it("valid token → token stripped from body before agent", async () => {
    vi.mocked(verifyContactToken).mockReturnValue(PROVIDER_PROFILE_ID);

    const handler = getHandler();
    await handler({ event: BASE_EVENT, step: makeStep() });

    // The homeowner agent should receive a clean body, not the token.
    const agentCall = vi.mocked(runHomeownerAgent).mock.calls[0];
    const bodyArg = agentCall[1] as string;
    expect(bodyArg).not.toContain("VILLAGE-");
    expect(bodyArg).not.toContain("village-");
  });

  it("body is only the token → agent receives placeholder 'Hi'", async () => {
    vi.mocked(verifyContactToken).mockReturnValue(PROVIDER_PROFILE_ID);

    const handler = getHandler();
    await handler({
      event: { ...BASE_EVENT, data: { ...BASE_EVENT.data, body: "VILLAGE-only-token" } },
      step: makeStep(),
    });

    const agentCall = vi.mocked(runHomeownerAgent).mock.calls[0];
    const bodyArg = agentCall[1] as string;
    expect(bodyArg).toBe("Hi");
  });

  it("token with trailing text → stripped body retains trailing text", async () => {
    vi.mocked(verifyContactToken).mockReturnValue(PROVIDER_PROFILE_ID);

    const handler = getHandler();
    await handler({
      event: {
        ...BASE_EVENT,
        data: {
          ...BASE_EVENT.data,
          body: "VILLAGE-some-token I need a plumber",
        },
      },
      step: makeStep(),
    });

    const agentCall = vi.mocked(runHomeownerAgent).mock.calls[0];
    const bodyArg = agentCall[1] as string;
    expect(bodyArg).toBe("I need a plumber");
  });

  it("invalid token → treated as normal message, body passed through as-is", async () => {
    vi.mocked(verifyContactToken).mockReturnValue(null);

    const handler = getHandler();
    await handler({ event: BASE_EVENT, step: makeStep() });

    // No linkedProviderProfileId update.
    const updateCalls = vi.mocked(prisma.conversation.update).mock.calls;
    const linkCall = updateCalls.find(
      (c) =>
        (c[0] as { data: { linkedProviderProfileId?: string } }).data
          .linkedProviderProfileId !== undefined,
    );
    expect(linkCall).toBeUndefined();

    // Body passed through unchanged.
    const agentCall = vi.mocked(runHomeownerAgent).mock.calls[0];
    const bodyArg = agentCall[1] as string;
    expect(bodyArg).toBe("VILLAGE-some-token-value");
  });

  it("invalid token → warning logged", async () => {
    vi.mocked(verifyContactToken).mockReturnValue(null);

    const handler = getHandler();
    await handler({ event: BASE_EVENT, step: makeStep() });

    expect(vi.mocked(logger.warn)).toHaveBeenCalledWith(
      "inbound.contact_token_invalid",
      expect.objectContaining({
        conversationId: CTX.conversationId,
      }),
    );
  });

  it("valid token → ConversationEvent created with kind 'customer_inquiry'", async () => {
    vi.mocked(verifyContactToken).mockReturnValue(PROVIDER_PROFILE_ID);

    const handler = getHandler();
    await handler({ event: BASE_EVENT, step: makeStep() });

    expect(vi.mocked(prisma.conversationEvent.create)).toHaveBeenCalledWith({
      data: expect.objectContaining({
        tenantId: PROVIDER_PROFILE_ID,
        conversationId: CTX.conversationId,
        customerActorId: CTX.actorId,
        kind: "customer_inquiry",
        metadata: { source: "contact_button" },
      }),
    });
  });

  it("valid token → ConversationEvent summary includes homeowner name", async () => {
    vi.mocked(verifyContactToken).mockReturnValue(PROVIDER_PROFILE_ID);
    vi.mocked(prisma.actor.findUnique).mockResolvedValue(
      { firstName: "Maya" } as never,
    );

    const handler = getHandler();
    await handler({ event: BASE_EVENT, step: makeStep() });

    const createCall = vi.mocked(prisma.conversationEvent.create).mock.calls[0];
    const summary = (createCall[0] as { data: { summary: string } }).data.summary;
    expect(summary).toContain("Maya");
    expect(summary).toContain("contact button");
  });

  it("case-insensitive detection: 'village-abc123' is detected", async () => {
    vi.mocked(verifyContactToken).mockReturnValue(PROVIDER_PROFILE_ID);

    const handler = getHandler();
    await handler({
      event: {
        ...BASE_EVENT,
        data: { ...BASE_EVENT.data, body: "village-lowercase-token" },
      },
      step: makeStep(),
    });

    expect(vi.mocked(verifyContactToken)).toHaveBeenCalledWith("lowercase-token");
  });

  it("case-insensitive detection: 'Village-abc123' mixed case is detected", async () => {
    vi.mocked(verifyContactToken).mockReturnValue(PROVIDER_PROFILE_ID);

    const handler = getHandler();
    await handler({
      event: {
        ...BASE_EVENT,
        data: { ...BASE_EVENT.data, body: "Village-MixedCase-Token" },
      },
      step: makeStep(),
    });

    expect(vi.mocked(verifyContactToken)).toHaveBeenCalledWith("MixedCase-Token");
  });

  it("non-homeowner_dm mode → token detection skipped entirely", async () => {
    vi.mocked(resolveContext).mockResolvedValue(
      Object.freeze({ ...CTX, mode: "provider_dm" as const, role: "provider" as const }),
    );
    vi.mocked(verifyContactToken).mockReturnValue(PROVIDER_PROFILE_ID);

    const { runProviderAgent } = await import("@/agents/provider/run");
    vi.mocked(runProviderAgent).mockResolvedValue({
      text: "Provider reply.",
      toolCalls: [],
    });

    const handler = getHandler();
    await handler({ event: BASE_EVENT, step: makeStep() });

    // verifyContactToken should never be called for non-homeowner_dm.
    expect(vi.mocked(verifyContactToken)).not.toHaveBeenCalled();
  });

  it("message without VILLAGE- prefix → normal flow, no token check", async () => {
    const handler = getHandler();
    await handler({
      event: {
        ...BASE_EVENT,
        data: { ...BASE_EVENT.data, body: "I need help with my sink" },
      },
      step: makeStep(),
    });

    expect(vi.mocked(verifyContactToken)).not.toHaveBeenCalled();

    const agentCall = vi.mocked(runHomeownerAgent).mock.calls[0];
    const bodyArg = agentCall[1] as string;
    expect(bodyArg).toBe("I need help with my sink");
  });
});
