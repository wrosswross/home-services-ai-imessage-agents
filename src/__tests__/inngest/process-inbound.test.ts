// Tests for the processInboundSms Inngest function.
// All external dependencies are mocked; no live DB or Blooio calls.

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
vi.mock("@/lib/gateway/deps", async () =>
  (await import("@/__tests__/helpers/gateway-memory")).gatewayDepsModuleMock(),
);

vi.mock("@/lib/prisma", () => ({
  prisma: {
    message: {
      findFirst: vi.fn(),
      findUnique: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
      findMany: vi.fn(),
      deleteMany: vi.fn(),
    },
    messageAttachment: { create: vi.fn(), deleteMany: vi.fn() },
    conversation: {
      update: vi.fn(),
      findFirst: vi.fn(),
      findUnique: vi.fn(),
      delete: vi.fn(),
    },
    conversationNeed: {
      findFirst: vi.fn().mockResolvedValue(null),
      update: vi.fn(),
      deleteMany: vi.fn(),
    },
    conversationContext: {
      findUnique: vi.fn().mockResolvedValue(null),
      update: vi.fn(),
      create: vi.fn(),
      deleteMany: vi.fn(),
    },
    conversationEvent: { create: vi.fn(), deleteMany: vi.fn() },
    conversationParticipant: { deleteMany: vi.fn() },
    usageLedger: { deleteMany: vi.fn() },
    transportLedger: { deleteMany: vi.fn() },
    outboundQueueItem: { deleteMany: vi.fn() },
    actor: { findFirst: vi.fn(), findUnique: vi.fn() },
    $queryRaw: vi.fn().mockResolvedValue([]),
    $executeRaw: vi.fn().mockResolvedValue(1),
    inboxTask: { findFirst: vi.fn().mockResolvedValue(null), update: vi.fn() },
  },
}));

vi.mock("@/lib/contact-token", () => ({
  verifyContactToken: vi.fn().mockReturnValue(null),
}));

vi.mock("@/lib/resolver", () => ({
  resolveContext: vi.fn(),
}));

vi.mock("@/lib/channels/blooio/adapter", () => ({
  blooioAdapter: {
    send: vi.fn(),
    sendAttachments: vi.fn(),
    sendContactCard: vi.fn(),
    drain: vi.fn(),
  },
}));

vi.mock("@/lib/channels/blooio/v2-resources", () => ({
  blooioContactSupportsImessage: vi.fn().mockResolvedValue(false),
  blooioSendPoll: vi.fn().mockResolvedValue({ ok: false, pollId: null }),
}));

// Keep the REAL keyword matchers (pure) but stub the DB-backed suppression
// helpers so the pipeline short-circuit can be exercised without a database.
vi.mock("@/lib/suppression/sms", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/suppression/sms")>();
  return {
    ...actual,
    isSmsSuppressed: vi.fn().mockResolvedValue(false),
    suppressSms: vi.fn().mockResolvedValue(undefined),
    allowSms: vi.fn().mockResolvedValue(1),
    lookupActorKindByPhone: vi.fn().mockResolvedValue(null),
  };
});

vi.mock("@/lib/delivery/notify-provider", () => ({
  notifyProvider: vi.fn().mockResolvedValue({ ok: true }),
}));

vi.mock("@/lib/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

vi.mock("@/lib/messaging/gate-customer-send", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/lib/messaging/gate-customer-send")>();
  return {
    ...actual,
    inboundReplyMaySend: vi.fn().mockResolvedValue(true),
  };
});

vi.mock("@/agents/homeowner/run", () => ({
  runHomeownerAgent: vi.fn(),
}));

vi.mock("@/agents/prospect/run", () => ({
  runProspectAgent: vi.fn(),
}));

vi.mock("@/lib/prospect/draft", () => ({
  getOrCreateSignupDraft: vi.fn(),
  updateSignupDraft: vi.fn(),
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

vi.mock("@/agents/crew/run", () => ({
  runCrewAgent: vi.fn(),
}));

vi.mock("@/lib/group/setup", () => ({
  getGroupSetupState: vi.fn().mockResolvedValue("done"),
  isGroupSetupNeeded: vi.fn().mockResolvedValue(false),
  beginGroupSetup: vi.fn().mockResolvedValue(undefined),
  markGroupSetupDone: vi.fn().mockResolvedValue(undefined),
  handleGroupSetupAnswer: vi
    .fn()
    .mockResolvedValue({ text: "Got it.", toolCalls: [] }),
}));

vi.mock("@/lib/inbox/task-sync", () => ({
  syncProviderTurnToTask: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@/lib/inbox/create-inbox-task", () => ({
  createInboxTask: vi
    .fn()
    .mockResolvedValue({ ok: true, taskId: "task-1", created: true }),
}));

vi.mock("@/lib/inbox/task-lifecycle", () => ({
  reopenInboxTask: vi
    .fn()
    .mockResolvedValue({ ok: false, reason: "task_not_found" }),
}));

vi.mock("@/lib/locale/preferred-language", () => ({
  refreshDetectedConversationLanguage: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@/lib/crew/attach-inbound-photos", () => ({
  attachInboundCrewPhotos: vi
    .fn()
    .mockResolvedValue({ attached: 0, dispatchId: null }),
}));

vi.mock("@/lib/channels/blooio/client", () => ({
  startTypingPulse: vi.fn(() => () => {}),
  blooioStopTyping: vi.fn().mockResolvedValue(undefined),
  blooioMarkAsRead: vi.fn().mockResolvedValue(undefined),
  blooioSendReaction: vi.fn().mockResolvedValue({ ok: true }),
  blooioChatIdFromInbound: vi.fn(
    ({
      from,
      isGroup,
      groupId,
    }: {
      from: string;
      isGroup?: boolean;
      groupId?: string | null;
    }) => (isGroup && groupId ? groupId : from),
  ),
}));

vi.mock("@/lib/calendar/handle-reschedule-consent", () => ({
  handleCustomerRescheduleConsent: vi.fn().mockResolvedValue(null),
}));

vi.mock("@/lib/crew/handle-clock-in-reply", () => ({
  handleCrewClockInReply: vi.fn().mockResolvedValue(null),
}));

vi.mock("@/lib/provider/notify-village", () => ({
  notifyVillage: vi.fn().mockResolvedValue(undefined),
  shouldPushInboundToProvider: vi.fn(
    (mode: string) =>
      mode === "customer_group" ||
      mode === "crew_dm" ||
      mode === "team_group" ||
      mode === "homeowner_dm" ||
      mode === "parent_dm",
  ),
}));

vi.mock("@/lib/first-session/founder-group", () => ({
  runFounderHandoff: vi.fn().mockResolvedValue({ groupOpened: true }),
}));

// Mock inngest client to avoid env.ts validation at import time.
vi.mock("@/lib/inngest", () => ({
  inngest: {
    createFunction: vi.fn(
      (
        opts: { id: string },
        trigger: unknown,
        handler: (args: unknown) => unknown,
      ) => {
        const fn = Object.assign((args: unknown) => handler(args), {
          opts,
          trigger,
          fn: handler,
        });
        return fn;
      },
    ),
    send: vi.fn(),
  },
}));

import { prisma } from "@/lib/prisma";
import { resolveContext } from "@/lib/resolver";
import { blooioAdapter } from "@/lib/channels/blooio/adapter";
import {
  blooioContactSupportsImessage,
  blooioSendPoll,
} from "@/lib/channels/blooio/v2-resources";
import { runHomeownerAgent } from "@/agents/homeowner/run";
import { runProspectAgent } from "@/agents/prospect/run";
import {
  getOrCreateSignupDraft,
  updateSignupDraft,
} from "@/lib/prospect/draft";
import { runProviderAgent } from "@/agents/provider/run";
import { runCrewAgent } from "@/agents/crew/run";
import {
  isSmsSuppressed,
  suppressSms,
  allowSms,
  lookupActorKindByPhone,
} from "@/lib/suppression/sms";
import { notifyProvider } from "@/lib/delivery/notify-provider";
import { createInboxTask } from "@/lib/inbox/create-inbox-task";
import { reopenInboxTask } from "@/lib/inbox/task-lifecycle";
import { attachInboundCrewPhotos } from "@/lib/crew/attach-inbound-photos";
import { inngest } from "@/lib/inngest";
import { processInboundSms } from "@/inngest/functions/process-inbound";
import {
  blooioMarkAsRead,
  blooioSendReaction,
  startTypingPulse,
} from "@/lib/channels/blooio/client";
import { notifyVillage } from "@/lib/provider/notify-village";
import { handleCustomerRescheduleConsent } from "@/lib/calendar/handle-reschedule-consent";
import { handleCrewClockInReply } from "@/lib/crew/handle-clock-in-reply";
import { runCustomerGroupAgent } from "@/agents/customer-group/run";
import { runTeamGroupAgent } from "@/agents/team-group/run";
import { logger } from "@/lib/logger";
import { VILLAGE_HOUSE_TENANT_ID } from "@/lib/constants";
import {
  FIRST_SESSION_FACT_KEY,
  FIRST_SESSION_FORK_QUESTION,
  FIRST_SESSION_NEED_WORK_SEED,
  FIRST_SESSION_OPTION_HOME_SERVICE,
  FIRST_SESSION_OPTION_NEED_WORK,
  FIRST_SESSION_POLL_TITLE,
  formatFirstSessionForkBubbles,
} from "@/lib/first-session";
import {
  FIRST_SESSION_HOMEOWNER_FALLBACK_REPLY,
  PROSPECT_FALLBACK_REPLY,
} from "@/lib/first-session/fallback";
import { JOIN_BUSINESS_NAME_REPLY } from "@/lib/first-session/join";
import { runFounderHandoff } from "@/lib/first-session/founder-group";

// ─── Helpers ─────────────────────────────────────────────────────────────────

const BASE_EVENT = {
  data: {
    messageSid: "msg-001",
    from: "+14045550101",
    to: "+14041000005",
    body: "hello",
    receivedAt: new Date().toISOString(),
  },
};

const CTX = Object.freeze({
  conversationId: "conv-1",
  mode: "homeowner_dm" as const,
  channel: "sms" as const,
  tenantId: "tenant-1",
  actorId: "actor-1",
  role: "homeowner" as const,
  participants: Object.freeze([
    { actorId: "actor-1", role: "homeowner" as const, name: null },
  ]),
  scopedToProviderProfileId: null,
});

// Minimal Inngest step runner: executes the callback synchronously.
function makeStep() {
  return {
    run: vi.fn(async (_name: string, fn: () => unknown) => fn()),
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.unstubAllGlobals();
  vi.mocked(prisma.message.findFirst).mockResolvedValue(null);
  vi.mocked(prisma.message.create).mockResolvedValue({
    id: "new-msg",
  } as never);
  vi.mocked(prisma.message.update).mockResolvedValue({
    id: "new-msg",
  } as never);
  vi.mocked(prisma.message.findMany).mockResolvedValue([]);
  vi.mocked(prisma.message.findUnique).mockResolvedValue(null);
  vi.mocked(blooioSendReaction).mockResolvedValue({ ok: true });
  vi.mocked(prisma.$executeRaw).mockResolvedValue(1);
  vi.mocked(prisma.messageAttachment.create).mockResolvedValue({} as never);
  vi.mocked(prisma.conversation.update).mockResolvedValue({} as never);
  vi.mocked(resolveContext).mockResolvedValue(CTX);
  vi.mocked(blooioAdapter.send).mockResolvedValue({
    messageSid: "outbound-sid",
    status: "accepted",
  });
  vi.mocked(blooioAdapter.sendContactCard).mockResolvedValue({
    messageSid: "card-sid",
    status: "accepted",
  });
  vi.mocked(blooioContactSupportsImessage).mockResolvedValue(false);
  vi.mocked(blooioSendPoll).mockResolvedValue({ ok: false, pollId: null });
  // Default: agents return AgentLoopResult so existing tests don't break.
  vi.mocked(runHomeownerAgent).mockResolvedValue({
    text: "Got it, thanks.",
    toolCalls: [],
  });
  vi.mocked(runProviderAgent).mockResolvedValue({
    text: "Got it. (Provider agent reply.)",
    toolCalls: [],
  });
  vi.mocked(runCrewAgent).mockResolvedValue({
    text: "Thanks, noted.",
    toolCalls: [],
  });
  vi.mocked(runTeamGroupAgent).mockResolvedValue({
    text: "Thanks, noted.",
    toolCalls: [],
  });
  // Suppression defaults: sender not suppressed, DB helpers succeed.
  vi.mocked(isSmsSuppressed).mockResolvedValue(false);
  vi.mocked(suppressSms).mockResolvedValue(undefined);
  vi.mocked(allowSms).mockResolvedValue(1);
  vi.mocked(lookupActorKindByPhone).mockResolvedValue(null);
  vi.mocked(notifyProvider).mockResolvedValue({ ok: true });
  vi.mocked(prisma.conversation.findFirst).mockResolvedValue(null);
  vi.mocked(prisma.conversation.findUnique).mockResolvedValue({
    linkedProviderProfileId: null,
  } as never);
  vi.mocked(prisma.conversationContext.create).mockResolvedValue({} as never);
  vi.mocked(prisma.conversationContext.findUnique).mockResolvedValue(null);
  vi.mocked(handleCustomerRescheduleConsent).mockResolvedValue(null);
  vi.mocked(handleCrewClockInReply).mockResolvedValue(null);
});

// Extract the handler function from the Inngest function definition.
function getHandler() {
  // processInboundSms is an Inngest function object. Access its handler via the
  // internal structure. In tests we invoke it directly as a plain async function.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return (processInboundSms as any)["fn"] as (args: {
    event: typeof BASE_EVENT;
    step: ReturnType<typeof makeStep>;
  }) => Promise<unknown>;
}

describe("processInboundSms", () => {
  it("happy path: resolver runs, inbound persists, echo sends, outbound persists, timestamps update", async () => {
    const handler = getHandler();
    const result = await handler({ event: BASE_EVENT, step: makeStep() });

    expect(result).toEqual({ ok: true, sentMessageSid: "outbound-sid" });

    // Inbound message persisted.
    const creates = vi.mocked(prisma.message.create).mock.calls;
    const inbound = creates.find(
      (c) =>
        (c[0] as { data: { direction: string } }).data.direction === "inbound",
    );
    expect(inbound).toBeDefined();

    // Outbound message persisted.
    const outbound = creates.find(
      (c) =>
        (c[0] as { data: { direction: string } }).data.direction === "outbound",
    );
    expect(outbound).toBeDefined();

    // Conversation timestamps updated.
    expect(vi.mocked(prisma.conversation.update)).toHaveBeenCalledOnce();

    // Blooio send called with correct from/to and a stable inbound reply key.
    expect(vi.mocked(blooioAdapter.send)).toHaveBeenCalledWith({
      fromPhoneE164: BASE_EVENT.data.to,
      toPhoneE164: BASE_EVENT.data.from,
      body: expect.stringContaining("Got it"),
      idempotencyKey: `inbound-reply:${BASE_EVENT.data.messageSid}`,
    });
  });

  it("duplicate messageSid → returns { duplicate: true }, no persist or send", async () => {
    vi.mocked(prisma.message.findFirst).mockResolvedValue({
      id: "existing",
    } as never);

    const handler = getHandler();
    const result = await handler({ event: BASE_EVENT, step: makeStep() });

    expect(result).toEqual({ duplicate: true });
    expect(vi.mocked(prisma.message.create)).not.toHaveBeenCalled();
    expect(vi.mocked(blooioAdapter.send)).not.toHaveBeenCalled();
  });

  it("resolver returns null → returns { dropped: true }, no persist or send", async () => {
    vi.mocked(resolveContext).mockResolvedValue(null);

    const handler = getHandler();
    const result = await handler({ event: BASE_EVENT, step: makeStep() });

    expect(result).toEqual({ dropped: true });
    expect(vi.mocked(prisma.message.create)).not.toHaveBeenCalled();
    expect(vi.mocked(blooioAdapter.send)).not.toHaveBeenCalled();
  });

  it("customer_group with an active reschedule request handles consent before the agent", async () => {
    vi.mocked(resolveContext).mockResolvedValue(
      Object.freeze({
        ...CTX,
        mode: "customer_group" as const,
        role: "homeowner" as const,
      }),
    );
    vi.mocked(handleCustomerRescheduleConsent).mockResolvedValueOnce({
      handled: true,
      decision: "accepted",
      text: "Thanks, you are all set for the new time.",
      toolCalls: [],
    } as never);

    const handler = getHandler();
    const result = await handler({
      event: {
        data: {
          ...BASE_EVENT.data,
          body: "yes",
          isGroup: true,
          groupId: "grp-abc",
        },
      } as typeof BASE_EVENT,
      step: makeStep(),
    });

    expect(result).toEqual({ ok: true, sentMessageSid: "outbound-sid" });
    expect(vi.mocked(handleCustomerRescheduleConsent)).toHaveBeenCalled();
    expect(vi.mocked(runCustomerGroupAgent)).not.toHaveBeenCalled();
    expect(vi.mocked(blooioAdapter.send)).toHaveBeenCalledWith(
      expect.objectContaining({
        body: "Thanks, you are all set for the new time.",
      }),
    );
  });

  it("founder group (lead + Avery): inbound is recorded, no agent turn, no reply", async () => {
    vi.mocked(resolveContext).mockResolvedValue(
      Object.freeze({
        ...CTX,
        mode: "customer_group" as const,
        tenantId: VILLAGE_HOUSE_TENANT_ID,
      }),
    );
    vi.mocked(prisma.conversationContext.findUnique).mockResolvedValue({
      collectedFacts: { __founder_group: true },
    } as never);

    const handler = getHandler();
    const result = await handler({
      event: {
        data: {
          ...BASE_EVENT.data,
          body: "Hey Avery, thanks for the intro",
          isGroup: true,
          groupId: "grp-1",
        },
      } as typeof BASE_EVENT,
      step: makeStep(),
    });

    expect(result).toEqual({ silent: true, reason: "founder_group" });
    const inbound = vi
      .mocked(prisma.message.create)
      .mock.calls.find(
        (c) =>
          (c[0] as { data: { direction: string } }).data.direction ===
          "inbound",
      );
    expect(inbound).toBeDefined();
    expect(vi.mocked(runCustomerGroupAgent)).not.toHaveBeenCalled();
    expect(vi.mocked(blooioAdapter.send)).not.toHaveBeenCalled();
    expect(vi.mocked(notifyVillage)).not.toHaveBeenCalled();
  });

  it("NEW!!! clears every child row before deleting the conversation", async () => {
    vi.mocked(prisma.message.findMany).mockResolvedValue([
      { id: "m-1" },
    ] as never);
    const order: string[] = [];
    const track = (name: string) => async () => {
      order.push(name);
      return { count: 1 } as never;
    };
    vi.mocked(prisma.conversationEvent.deleteMany).mockImplementation(
      track("events") as never,
    );
    vi.mocked(prisma.conversationNeed.deleteMany).mockImplementation(
      track("needs") as never,
    );
    vi.mocked(prisma.outboundQueueItem.deleteMany).mockImplementation(
      track("queue") as never,
    );
    vi.mocked(prisma.message.deleteMany).mockImplementation(
      track("messages") as never,
    );
    vi.mocked(prisma.conversationParticipant.deleteMany).mockImplementation(
      track("participants") as never,
    );
    vi.mocked(prisma.conversation.delete).mockImplementation(
      track("conversation") as never,
    );

    const handler = getHandler();
    await handler({
      event: { data: { ...BASE_EVENT.data, body: "NEW!!!" } },
      step: makeStep(),
    });

    expect(order.at(-1)).toBe("conversation");
    expect(order).toEqual(
      expect.arrayContaining([
        "events",
        "needs",
        "queue",
        "messages",
        "participants",
      ]),
    );
  });

  it("founder group: NEW!!! is left unanswered instead of wiping the group", async () => {
    vi.mocked(resolveContext).mockResolvedValue(
      Object.freeze({
        ...CTX,
        mode: "customer_group" as const,
        tenantId: VILLAGE_HOUSE_TENANT_ID,
      }),
    );
    vi.mocked(prisma.conversationContext.findUnique).mockResolvedValue({
      collectedFacts: { __founder_group: true },
    } as never);

    const handler = getHandler();
    const result = await handler({
      event: {
        data: {
          ...BASE_EVENT.data,
          body: "NEW!!!",
          isGroup: true,
          groupId: "grp-1",
        },
      } as typeof BASE_EVENT,
      step: makeStep(),
    });

    expect(result).toEqual({ silent: true, reason: "founder_group" });
    expect(vi.mocked(blooioAdapter.send)).not.toHaveBeenCalled();
  });

  it("homepage chat yes: says a group is starting, then hands off to Avery", async () => {
    vi.mocked(resolveContext).mockResolvedValue(
      Object.freeze({ ...CTX, tenantId: VILLAGE_HOUSE_TENANT_ID }),
    );
    vi.mocked(prisma.conversationContext.findUnique).mockResolvedValue({
      collectedFacts: { [FIRST_SESSION_FACT_KEY]: "awaiting_chat_yes" },
    } as never);

    const handler = getHandler();
    await handler({
      event: { data: { ...BASE_EVENT.data, body: "YES" } },
      step: makeStep(),
    });

    expect(vi.mocked(blooioAdapter.send)).toHaveBeenCalledWith(
      expect.objectContaining({
        toPhoneE164: BASE_EVENT.data.from,
        body: "Starting a group text with you and Avery now.",
      }),
    );
    expect(vi.mocked(runFounderHandoff)).toHaveBeenCalledWith(
      expect.objectContaining({
        dmConversationId: CTX.conversationId,
        leadActorId: CTX.actorId,
        leadPhoneE164: BASE_EVENT.data.from,
        path: "chat",
        intro:
          "Hi! Meet Avery Hollis, Village's founder. Avery, they texted in from village.example.com and wanted to chat. I'll let you two take it from here.",
      }),
    );
    expect(vi.mocked(runProspectAgent)).not.toHaveBeenCalled();
  });

  it("customer_group mode → echo null → returns { silent: true }, no send", async () => {
    vi.mocked(resolveContext).mockResolvedValue(
      Object.freeze({ ...CTX, mode: "customer_group" as const }),
    );

    const handler = getHandler();
    const result = await handler({ event: BASE_EVENT, step: makeStep() });

    expect(result).toEqual({ silent: true });
    expect(vi.mocked(blooioAdapter.send)).not.toHaveBeenCalled();
  });

  it("customer_group transport rejects a leaked SILENT control token", async () => {
    vi.mocked(resolveContext).mockResolvedValue(
      Object.freeze({ ...CTX, mode: "customer_group" as const }),
    );
    vi.mocked(runCustomerGroupAgent).mockImplementationOnce(
      async (_ctx, _body, groupCtx) => {
        await groupCtx.onThreadSend?.(
          "This is about soccer, not the service visit.\n\nSILENT",
        );
        return { text: null, toolCalls: [] };
      },
    );

    const handler = getHandler();
    const result = await handler({
      event: {
        data: {
          ...BASE_EVENT.data,
          isGroup: true,
          groupId: "grp-abc",
        },
      } as typeof BASE_EVENT,
      step: makeStep(),
    });

    expect(result).toEqual({ silent: true });
    expect(vi.mocked(blooioAdapter.send)).not.toHaveBeenCalled();
    const outboundCreates = vi
      .mocked(prisma.message.create)
      .mock.calls.filter(
        (call) =>
          (call[0] as { data: { direction: string } }).data.direction ===
          "outbound",
      );
    expect(outboundCreates).toHaveLength(0);
  });

  it("Blooio send fails → outbound persisted with status failed, function still returns ok", async () => {
    vi.mocked(blooioAdapter.send).mockResolvedValue({
      messageSid: "failed-sid",
      status: "failed",
      error: "network error",
    });

    const handler = getHandler();
    const result = await handler({ event: BASE_EVENT, step: makeStep() });

    expect(result).toEqual({ ok: true, sentMessageSid: "failed-sid" });

    const creates = vi.mocked(prisma.message.create).mock.calls;
    const outbound = creates.find(
      (c) =>
        (c[0] as { data: { direction: string; status: string } }).data
          .direction === "outbound",
    );
    expect((outbound![0] as { data: { status: string } }).data.status).toBe(
      "failed",
    );
  });

  it("function declares concurrency key on event.data.from", () => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const config = (processInboundSms as any)["opts"] as {
      concurrency?: Array<{ key: string }>;
    };
    const concurrencyKey = config?.concurrency?.[0]?.key;
    expect(concurrencyKey).toBe("event.data.from");
  });

  it("homeowner_dm mode → runHomeownerAgent called", async () => {
    vi.mocked(resolveContext).mockResolvedValue(
      Object.freeze({ ...CTX, mode: "homeowner_dm" as const }),
    );
    vi.mocked(runHomeownerAgent).mockResolvedValue({
      text: "Here are local plumbers near 30301.",
      toolCalls: [],
    });

    const handler = getHandler();
    const result = await handler({ event: BASE_EVENT, step: makeStep() });

    expect(result).toEqual({ ok: true, sentMessageSid: "outbound-sid" });
    expect(vi.mocked(runHomeownerAgent)).toHaveBeenCalledOnce();
    // Echo generates from mode map; homeowner_dm would produce echo text
    // but the agent should be called instead of falling through to echo.
    expect(vi.mocked(blooioAdapter.send)).toHaveBeenCalledWith(
      expect.objectContaining({ body: "Here are local plumbers near 30301." }),
    );
  });

  it("provider_dm mode → runProviderAgent called, runHomeownerAgent NOT called", async () => {
    vi.mocked(resolveContext).mockResolvedValue(
      Object.freeze({
        ...CTX,
        mode: "provider_dm" as const,
        role: "provider" as const,
      }),
    );
    vi.mocked(runProviderAgent).mockResolvedValue({
      text: "3:00pm — Maya Patel — 142 Maple Ave.",
      toolCalls: [],
    });

    const handler = getHandler();
    const result = await handler({ event: BASE_EVENT, step: makeStep() });

    expect(result).toEqual({ ok: true, sentMessageSid: "outbound-sid" });
    expect(vi.mocked(runProviderAgent)).toHaveBeenCalledOnce();
    expect(vi.mocked(runHomeownerAgent)).not.toHaveBeenCalled();
    expect(vi.mocked(blooioAdapter.send)).toHaveBeenCalledWith(
      expect.objectContaining({ body: "3:00pm, Maya Patel, 142 Maple Ave." }),
    );
  });

  describe("provider_dm draft preview", () => {
    const LINK = "https://village.example.com/invoices/tok-receipt";
    const draftCall = {
      id: "tu_draft",
      name: "draft_invoice",
      input: {},
      result:
        "OK: Receipt created. Not delivered to the customer yet.\n" +
        `Customer: Bryce Tran\nLink: ${LINK}\n` +
        "Delivery: none (provider_preview_only)\n" +
        "Provider preview: Link attached to your reply automatically",
    };
    const QUESTION =
      "Receipt for $50 made, goes out as paid. Want any changes, or should I send it?";

    beforeEach(() => {
      vi.mocked(resolveContext).mockResolvedValue(
        Object.freeze({
          ...CTX,
          mode: "provider_dm" as const,
          role: "provider" as const,
        }),
      );
    });

    function outboundSendBodies(): unknown[] {
      return vi
        .mocked(blooioAdapter.send)
        .mock.calls.map((call) => call[0].body);
    }

    it("sends the send question and the Link as ONE unsplit SMS (thread send)", async () => {
      vi.mocked(runProviderAgent).mockImplementationOnce(
        async (_ctx, _body, options) => {
          await options?.onThreadSend?.(QUESTION, [draftCall]);
          return { text: QUESTION, toolCalls: [draftCall], threadSent: true };
        },
      );

      const handler = getHandler();
      await handler({ event: BASE_EVENT, step: makeStep() });

      expect(outboundSendBodies()).toEqual([`${QUESTION}\n${LINK}`]);
    });

    it("sends the Link in the final reply when there was no thread send", async () => {
      vi.mocked(runProviderAgent).mockResolvedValueOnce({
        text: QUESTION,
        toolCalls: [draftCall],
      });

      const handler = getHandler();
      await handler({ event: BASE_EVENT, step: makeStep() });

      expect(outboundSendBodies()).toEqual([`${QUESTION}\n${LINK}`]);
    });

    it("still delivers the Link when the only bubble went out before the draft", async () => {
      vi.mocked(runProviderAgent).mockImplementationOnce(
        async (_ctx, _body, options) => {
          await options?.onThreadSend?.("On it, making that receipt.", []);
          return {
            text: "On it, making that receipt.",
            toolCalls: [draftCall],
            threadSent: true,
          };
        },
      );

      const handler = getHandler();
      await handler({ event: BASE_EVENT, step: makeStep() });

      expect(outboundSendBodies()).toEqual([
        "On it, making that receipt.",
        `Want any changes, or should I send it?\n${LINK}`,
      ]);
    });
  });

  it("crew_dm mode → runCrewAgent called, other agents NOT called", async () => {
    vi.mocked(resolveContext).mockResolvedValue(
      Object.freeze({
        ...CTX,
        mode: "crew_dm" as const,
        role: "crew" as const,
      }),
    );
    vi.mocked(runCrewAgent).mockResolvedValue({
      text: "Thanks, noted.",
      toolCalls: [],
    });

    const handler = getHandler();
    await handler({ event: BASE_EVENT, step: makeStep() });

    expect(vi.mocked(runCrewAgent)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(runHomeownerAgent)).not.toHaveBeenCalled();
    expect(vi.mocked(runProviderAgent)).not.toHaveBeenCalled();
  });

  // ─── Memory extract + crew attention ────────────────────────────

  function inngestEventNames(): string[] {
    return vi
      .mocked(inngest.send)
      .mock.calls.map((call) => (call[0] as { name: string }).name);
  }

  it("provider_dm → emits comms/memory.extract with channel sms", async () => {
    vi.mocked(resolveContext).mockResolvedValue(
      Object.freeze({
        ...CTX,
        mode: "provider_dm" as const,
        role: "provider" as const,
      }),
    );
    vi.mocked(runProviderAgent).mockResolvedValue({
      text: "Logged the expense.",
      toolCalls: [],
    });
    vi.mocked(prisma.message.create)
      .mockResolvedValueOnce({ id: "inbound-1", attachmentMeta: [] } as never)
      .mockResolvedValueOnce({ id: "outbound-1" } as never);

    const handler = getHandler();
    const event = { data: { ...BASE_EVENT.data, body: "Log $40 for gas" } };
    await handler({ event, step: makeStep() });

    expect(inngestEventNames()).toContain("comms/memory.extract");

    const memoryEvent = vi
      .mocked(inngest.send)
      .mock.calls.map(
        (call) => call[0] as { name: string; data: Record<string, unknown> },
      )
      .find((e) => e.name === "comms/memory.extract")!;

    expect(memoryEvent.data).toMatchObject({
      tenantId: "tenant-1",
      conversationId: "conv-1",
      messageId: "inbound-1",
      actorId: "actor-1",
      body: "Log $40 for gas",
      agentReply: "Logged the expense.",
      mode: "provider_dm",
      channel: "sms",
    });
    expect(vi.mocked(createInboxTask)).not.toHaveBeenCalled();
  });

  it("crew_dm with non-empty inbound → createInboxTask crew_attention", async () => {
    vi.mocked(resolveContext).mockResolvedValue(
      Object.freeze({
        ...CTX,
        mode: "crew_dm" as const,
        role: "crew" as const,
      }),
    );
    vi.mocked(runCrewAgent).mockResolvedValue({
      text: "Got it, thanks.",
      toolCalls: [],
    });

    const handler = getHandler();
    const event = {
      data: { ...BASE_EVENT.data, body: "Finished the Patel driveway" },
    };
    await handler({ event, step: makeStep() });

    expect(vi.mocked(reopenInboxTask)).toHaveBeenCalledWith(
      expect.objectContaining({
        tenantId: "tenant-1",
        kind: "crew_attention",
        reason: "crew_issue",
        referencedConversationId: "conv-1",
      }),
    );
    expect(vi.mocked(createInboxTask)).toHaveBeenCalledWith({
      tenantId: "tenant-1",
      kind: "crew_attention",
      title: "Finished the Patel driveway",
      preview: "Finished the Patel driveway",
      subjectActorId: "actor-1",
      referencedConversationId: "conv-1",
    });
    expect(inngestEventNames()).not.toContain("comms/memory.extract");
  });

  it("crew_dm truncates long inbound for crew_attention title/preview", async () => {
    vi.mocked(resolveContext).mockResolvedValue(
      Object.freeze({
        ...CTX,
        mode: "crew_dm" as const,
        role: "crew" as const,
      }),
    );
    vi.mocked(runCrewAgent).mockResolvedValue({
      text: "Noted.",
      toolCalls: [],
    });

    const longBody = "x".repeat(600);
    const handler = getHandler();
    const event = { data: { ...BASE_EVENT.data, body: longBody } };
    await handler({ event, step: makeStep() });

    expect(vi.mocked(createInboxTask)).toHaveBeenCalledWith({
      tenantId: "tenant-1",
      kind: "crew_attention",
      title: "x".repeat(200),
      preview: "x".repeat(500),
      subjectActorId: "actor-1",
      referencedConversationId: "conv-1",
    });
  });

  it("homeowner_dm → emits memory.extract (continuity spine) and no crew_attention", async () => {
    vi.mocked(resolveContext).mockResolvedValue(
      Object.freeze({ ...CTX, mode: "homeowner_dm" as const }),
    );
    vi.mocked(runHomeownerAgent).mockResolvedValue({
      text: "Here are a few options.",
      toolCalls: [],
    });
    vi.mocked(prisma.message.create)
      .mockResolvedValueOnce({
        id: "inbound-ho-1",
        attachmentMeta: [],
      } as never)
      .mockResolvedValueOnce({ id: "outbound-ho-1" } as never);

    const handler = getHandler();
    await handler({ event: BASE_EVENT, step: makeStep() });

    expect(inngestEventNames()).toContain("comms/memory.extract");
    const memoryEvent = vi
      .mocked(inngest.send)
      .mock.calls.map(
        (call) => call[0] as { name: string; data: Record<string, unknown> },
      )
      .find((e) => e.name === "comms/memory.extract")!;
    expect(memoryEvent.data).toMatchObject({
      mode: "homeowner_dm",
      channel: "sms",
      perspective: "customer",
    });
    expect(vi.mocked(createInboxTask)).not.toHaveBeenCalled();
  });

  it("crew_dm with empty/whitespace inbound → skips createInboxTask", async () => {
    vi.mocked(resolveContext).mockResolvedValue(
      Object.freeze({
        ...CTX,
        mode: "crew_dm" as const,
        role: "crew" as const,
      }),
    );
    vi.mocked(runCrewAgent).mockResolvedValue({
      text: "Thanks.",
      toolCalls: [],
    });

    const handler = getHandler();
    const event = { data: { ...BASE_EVENT.data, body: "   " } };
    await handler({ event, step: makeStep() });

    expect(vi.mocked(createInboxTask)).not.toHaveBeenCalled();
  });

  it("coalesced dedupe: event with coalescedSids containing persisted SID → duplicate", async () => {
    vi.mocked(prisma.message.findFirst).mockResolvedValue({
      id: "existing",
    } as never);

    const eventWithCoalesced = {
      data: {
        ...BASE_EVENT.data,
        messageSid: "brand-new-sid",
        coalescedSids: ["already-persisted-sid"],
      },
    };

    const handler = getHandler();
    const result = await handler({
      event: eventWithCoalesced,
      step: makeStep(),
    });

    expect(result).toEqual({ duplicate: true });
  });

  // ─── SMS opt-out / opt-in short-circuit ──────────────────────────────────────

  it("body 'STOP' → suppresses sender, sends confirmation, agent NOT invoked", async () => {
    const stopEvent = { data: { ...BASE_EVENT.data, body: "STOP" } };

    const handler = getHandler();
    const result = await handler({ event: stopEvent, step: makeStep() });

    expect(result).toEqual({ optOut: true });
    expect(vi.mocked(suppressSms)).toHaveBeenCalledWith(BASE_EVENT.data.from);

    // Compliance confirmation sent back to the sender from the Village number.
    expect(vi.mocked(blooioAdapter.send)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(blooioAdapter.send)).toHaveBeenCalledWith({
      fromPhoneE164: BASE_EVENT.data.to,
      toPhoneE164: BASE_EVENT.data.from,
      body: "You've been unsubscribed from Village texts. Reply START to opt back in.",
      bypassSuppression: true,
    });

    // Short-circuited before agent processing.
    expect(vi.mocked(resolveContext)).not.toHaveBeenCalled();
    expect(vi.mocked(runHomeownerAgent)).not.toHaveBeenCalled();
    expect(vi.mocked(runProviderAgent)).not.toHaveBeenCalled();
  });

  it("body 'Cancel.' from provider → NOT treated as opt-out (confirmation abort)", async () => {
    vi.mocked(lookupActorKindByPhone).mockResolvedValue("provider");
    const event = { data: { ...BASE_EVENT.data, body: "Cancel." } };

    const handler = getHandler();
    const result = await handler({ event, step: makeStep() });

    expect(vi.mocked(suppressSms)).not.toHaveBeenCalled();
    expect(vi.mocked(resolveContext)).toHaveBeenCalledOnce();
    expect(result).toEqual({ ok: true, sentMessageSid: "outbound-sid" });
  });

  it("body 'cancel my appointment' → NOT treated as opt-out (runs agent normally)", async () => {
    const event = {
      data: { ...BASE_EVENT.data, body: "cancel my appointment" },
    };

    const handler = getHandler();
    const result = await handler({ event, step: makeStep() });

    expect(vi.mocked(suppressSms)).not.toHaveBeenCalled();
    expect(vi.mocked(resolveContext)).toHaveBeenCalledOnce();
    expect(result).toEqual({ ok: true, sentMessageSid: "outbound-sid" });
  });

  it("STOP from customer in a group → suppresses + notifyProvider, no group post", async () => {
    vi.mocked(lookupActorKindByPhone).mockResolvedValue("homeowner");
    vi.mocked(prisma.conversation.findFirst).mockResolvedValue({
      id: "conv-group",
      tenantId: "tenant-1",
      participants: [
        {
          actor: {
            kind: "homeowner",
            phoneE164: BASE_EVENT.data.from,
            firstName: "Karen",
            lastName: "Nguyen",
          },
        },
      ],
    } as never);

    const stopEvent = {
      data: {
        ...BASE_EVENT.data,
        body: "STOP",
        isGroup: true,
        groupId: "grp-abc",
      },
    };

    const handler = getHandler();
    const result = await handler({ event: stopEvent, step: makeStep() });

    expect(result).toEqual({ optOut: true });
    expect(vi.mocked(suppressSms)).toHaveBeenCalledWith(BASE_EVENT.data.from);
    expect(vi.mocked(notifyProvider)).toHaveBeenCalledWith(
      expect.objectContaining({
        tenantId: "tenant-1",
        sourceConversationId: "conv-group",
        message: expect.stringContaining("Karen Nguyen opted out"),
      }),
    );
    // Only the 1:1 compliance confirmation; never a group send.
    expect(vi.mocked(blooioAdapter.send)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(blooioAdapter.send)).toHaveBeenCalledWith(
      expect.objectContaining({
        toPhoneE164: BASE_EVENT.data.from,
        bypassSuppression: true,
      }),
    );
  });

  it("STOP from provider → suppresses phone but does NOT notifyProvider", async () => {
    vi.mocked(lookupActorKindByPhone).mockResolvedValue("provider");
    const stopEvent = {
      data: {
        ...BASE_EVENT.data,
        body: "STOP",
        isGroup: true,
        groupId: "grp-abc",
      },
    };

    const handler = getHandler();
    const result = await handler({ event: stopEvent, step: makeStep() });

    expect(result).toEqual({ optOut: true });
    expect(vi.mocked(suppressSms)).toHaveBeenCalledWith(BASE_EVENT.data.from);
    expect(vi.mocked(notifyProvider)).not.toHaveBeenCalled();
  });

  it("body 'START' → re-enables sender, sends opt-in confirmation, agent NOT invoked", async () => {
    vi.mocked(allowSms).mockResolvedValue(1);
    const event = { data: { ...BASE_EVENT.data, body: "START" } };

    const handler = getHandler();
    const result = await handler({ event, step: makeStep() });

    expect(result).toEqual({ optIn: true });
    expect(vi.mocked(allowSms)).toHaveBeenCalledWith(BASE_EVENT.data.from);
    expect(vi.mocked(blooioAdapter.send)).toHaveBeenCalledWith({
      fromPhoneE164: BASE_EVENT.data.to,
      toPhoneE164: BASE_EVENT.data.from,
      body: "You're opted back in to Village texts.",
      bypassSuppression: true,
    });
    expect(vi.mocked(resolveContext)).not.toHaveBeenCalled();
  });

  it("body 'START' with nothing to re-enable → falls through to normal processing", async () => {
    vi.mocked(allowSms).mockResolvedValue(0);
    const event = { data: { ...BASE_EVENT.data, body: "START" } };

    const handler = getHandler();
    const result = await handler({ event, step: makeStep() });

    // No confirmation, resolver runs normally.
    expect(vi.mocked(resolveContext)).toHaveBeenCalledOnce();
    expect(result).toEqual({ ok: true, sentMessageSid: "outbound-sid" });
  });

  it("body 'YES' when not suppressed → normal reply (NOT an opt-in)", async () => {
    vi.mocked(isSmsSuppressed).mockResolvedValue(false);
    const event = { data: { ...BASE_EVENT.data, body: "YES" } };

    const handler = getHandler();
    const result = await handler({ event, step: makeStep() });

    expect(vi.mocked(allowSms)).not.toHaveBeenCalled();
    expect(vi.mocked(resolveContext)).toHaveBeenCalledOnce();
    expect(result).toEqual({ ok: true, sentMessageSid: "outbound-sid" });
  });

  it("body 'YES' when currently suppressed → treated as opt-in", async () => {
    vi.mocked(isSmsSuppressed).mockResolvedValue(true);
    vi.mocked(allowSms).mockResolvedValue(1);
    const event = { data: { ...BASE_EVENT.data, body: "YES" } };

    const handler = getHandler();
    const result = await handler({ event, step: makeStep() });

    expect(result).toEqual({ optIn: true });
    expect(vi.mocked(allowSms)).toHaveBeenCalledWith(BASE_EVENT.data.from);
    expect(vi.mocked(resolveContext)).not.toHaveBeenCalled();
  });

  // ─── Attachment ingestion (real MIME/size + marker formatting) ──────────────

  describe("attachment ingestion", () => {
    afterEach(() => {
      vi.unstubAllGlobals();
    });

    it("PDF attachment → persists real mimeType and a [document: ...] marker", async () => {
      vi.stubGlobal(
        "fetch",
        vi.fn().mockResolvedValue({
          headers: {
            get: (name: string) => {
              if (name === "content-type") return "application/pdf";
              if (name === "content-length") return "4096";
              return null;
            },
          },
        }),
      );

      const event = {
        data: {
          ...BASE_EVENT.data,
          attachmentUrls: ["https://cdn.example.com/invoice.pdf"],
        },
      };

      const handler = getHandler();
      await handler({ event, step: makeStep() });

      const attachmentCreate = vi.mocked(prisma.messageAttachment.create).mock
        .calls[0];
      const data = (
        attachmentCreate[0] as { data: { mimeType: string; sizeBytes: number } }
      ).data;
      expect(data.mimeType).toBe("application/pdf");
      expect(data.sizeBytes).toBe(4096);

      const creates = vi.mocked(prisma.message.create).mock.calls;
      const inbound = creates.find(
        (c) =>
          (c[0] as { data: { direction: string } }).data.direction ===
          "inbound",
      );
      const body = (inbound![0] as { data: { body: string } }).data.body;
      expect(body).toContain(
        "[document: https://cdn.example.com/invoice.pdf (application/pdf)]",
      );
      expect(body).not.toContain("[image:");
    });

    it("image attachment → keeps the exact [image: <url>] marker format", async () => {
      vi.stubGlobal(
        "fetch",
        vi.fn().mockResolvedValue({
          headers: {
            get: (name: string) => {
              if (name === "content-type") return "image/jpeg";
              if (name === "content-length") return "2048";
              return null;
            },
          },
        }),
      );

      const event = {
        data: {
          ...BASE_EVENT.data,
          attachmentUrls: ["https://cdn.example.com/photo.jpg"],
        },
      };

      const handler = getHandler();
      await handler({ event, step: makeStep() });

      const attachmentCreate = vi.mocked(prisma.messageAttachment.create).mock
        .calls[0];
      const data = (
        attachmentCreate[0] as { data: { mimeType: string; sizeBytes: number } }
      ).data;
      expect(data.mimeType).toBe("image/jpeg");
      expect(data.sizeBytes).toBe(2048);

      const creates = vi.mocked(prisma.message.create).mock.calls;
      const inbound = creates.find(
        (c) =>
          (c[0] as { data: { direction: string } }).data.direction ===
          "inbound",
      );
      const body = (inbound![0] as { data: { body: string } }).data.body;
      expect(body).toContain("[image: https://cdn.example.com/photo.jpg]");
    });

    it("crew_dm image MMS → attachInboundCrewPhotos with resolved attachments", async () => {
      vi.mocked(resolveContext).mockResolvedValue(
        Object.freeze({
          ...CTX,
          mode: "crew_dm" as const,
          role: "crew" as const,
        }),
      );
      vi.mocked(runCrewAgent).mockResolvedValue({
        text: "Got the photo.",
        toolCalls: [],
      });
      vi.stubGlobal(
        "fetch",
        vi.fn().mockResolvedValue({
          headers: {
            get: (name: string) => {
              if (name === "content-type") return "image/jpeg";
              if (name === "content-length") return "2048";
              return null;
            },
          },
        }),
      );

      const event = {
        data: {
          ...BASE_EVENT.data,
          body: "Before shot",
          attachmentUrls: ["https://cdn.example.com/job.jpg"],
        },
      };

      const handler = getHandler();
      await handler({ event, step: makeStep() });

      expect(vi.mocked(attachInboundCrewPhotos)).toHaveBeenCalledWith({
        tenantId: "tenant-1",
        actorId: "actor-1",
        conversationId: "conv-1",
        mode: "crew_dm",
        role: "crew",
        attachments: [
          {
            url: "https://cdn.example.com/job.jpg",
            mimeType: "image/jpeg",
            sizeBytes: 2048,
          },
        ],
      });
      expect(vi.mocked(runCrewAgent)).toHaveBeenCalledWith(
        expect.anything(),
        expect.stringContaining("[image: https://cdn.example.com/job.jpg]"),
        expect.anything(),
      );
    });

    it("clocks in on here plus a photo using the clean text body", async () => {
      vi.mocked(resolveContext).mockResolvedValue(
        Object.freeze({
          ...CTX,
          mode: "crew_dm" as const,
          role: "crew" as const,
        }),
      );
      vi.mocked(handleCrewClockInReply).mockResolvedValue({
        handled: true,
        outcome: "clocked_in",
        text: "You're clocked in.",
        toolCalls: [],
      });
      vi.stubGlobal(
        "fetch",
        vi.fn().mockResolvedValue({
          headers: {
            get: (name: string) => {
              if (name === "content-type") return "image/jpeg";
              if (name === "content-length") return "2048";
              return null;
            },
          },
        }),
      );

      const event = {
        data: {
          ...BASE_EVENT.data,
          body: "here",
          attachmentUrls: ["https://cdn.example.com/arrival.jpg"],
        },
      };

      const handler = getHandler();
      await handler({ event, step: makeStep() });

      expect(vi.mocked(handleCrewClockInReply)).toHaveBeenCalledWith(
        expect.objectContaining({ mode: "crew_dm", role: "crew" }),
        "here",
        BASE_EVENT.data.from,
        BASE_EVENT.data.messageSid,
      );
      expect(vi.mocked(runCrewAgent)).not.toHaveBeenCalled();
      expect(vi.mocked(createInboxTask)).not.toHaveBeenCalled();
      expect(vi.mocked(reopenInboxTask)).not.toHaveBeenCalled();
      expect(vi.mocked(blooioAdapter.send)).toHaveBeenCalledWith(
        expect.objectContaining({ body: "You're clocked in." }),
      );
    });

    it("clock-in SCRIPT runs before generate-reply and skips the crew agent", async () => {
      vi.mocked(resolveContext).mockResolvedValue(
        Object.freeze({
          ...CTX,
          mode: "crew_dm" as const,
          role: "crew" as const,
        }),
      );
      vi.mocked(handleCrewClockInReply).mockResolvedValue({
        handled: true,
        outcome: "clocked_in",
        text: "You're clocked in.",
        toolCalls: [],
      });

      const step = makeStep();
      const handler = getHandler();
      await handler({
        event: { data: { ...BASE_EVENT.data, body: "here" } },
        step,
      });

      const stepNames = step.run.mock.calls.map((c) => c[0] as string);
      expect(stepNames).toContain("clock-in-script");
      expect(stepNames).not.toContain("generate-reply");
      expect(stepNames.indexOf("persist-inbound")).toBeLessThan(
        stepNames.indexOf("clock-in-script"),
      );
      expect(vi.mocked(runCrewAgent)).not.toHaveBeenCalled();
      expect(vi.mocked(logger.info)).toHaveBeenCalledWith(
        "inbound.handled",
        expect.objectContaining({
          conversationId: "conv-1",
          mode: "crew_dm",
          class: "script",
        }),
      );
    });

    it("team_group clock-in SCRIPT skips runTeamGroupAgent", async () => {
      vi.mocked(resolveContext).mockResolvedValue(
        Object.freeze({
          ...CTX,
          mode: "team_group" as const,
          role: "crew" as const,
        }),
      );
      vi.mocked(handleCrewClockInReply).mockResolvedValue({
        handled: true,
        outcome: "clocked_in",
        text: "You're clocked in.",
        toolCalls: [],
      });
      vi.mocked(runTeamGroupAgent).mockResolvedValue({
        text: "should not run",
        toolCalls: [],
      });

      const handler = getHandler();
      await handler({
        event: {
          data: {
            ...BASE_EVENT.data,
            body: "here",
            isGroup: true,
            groupId: "grp-crew",
          },
        } as typeof BASE_EVENT,
        step: makeStep(),
      });

      expect(vi.mocked(handleCrewClockInReply)).toHaveBeenCalled();
      expect(vi.mocked(runTeamGroupAgent)).not.toHaveBeenCalled();
      expect(vi.mocked(blooioAdapter.send)).toHaveBeenCalledWith(
        expect.objectContaining({ body: "You're clocked in." }),
      );
    });
  });

  it("FAST TALK homeowner_dm runs prep inside the one inbound-turn step", async () => {
    const step = makeStep();
    const handler = getHandler();
    await handler({ event: BASE_EVENT, step });

    const stepNames = step.run.mock.calls.map((c) => c[0] as string);
    expect(stepNames[0]).toBe("inbound-turn");
    for (const gone of [
      "dedupe-check",
      "resolve-context",
      "provider-link",
      "persist-inbound",
      "first-session-script",
      "prepare-turn",
      "mark-inbound-read",
      "refresh-language",
      "pivot-check",
      "detect-review-reply",
      "generate-reply",
      "send-reply",
      "persist-outbound",
    ]) {
      expect(stepNames).not.toContain(gone);
    }
    expect(vi.mocked(logger.info)).toHaveBeenCalledWith(
      "inbound.handled",
      expect.objectContaining({
        conversationId: "conv-1",
        mode: "homeowner_dm",
        class: "fast_talk",
      }),
    );
  });

  it("provider_dm reads run in the one inbound-turn step instead of WRITE checkpoints", async () => {
    vi.mocked(resolveContext).mockResolvedValue(
      Object.freeze({
        ...CTX,
        mode: "provider_dm" as const,
        role: "provider" as const,
      }),
    );
    vi.mocked(runProviderAgent).mockResolvedValue({
      text: "3 jobs today.",
      toolCalls: [],
    });

    const step = makeStep();
    const handler = getHandler();
    await handler({ event: BASE_EVENT, step });

    const stepNames = step.run.mock.calls.map((c) => c[0] as string);
    expect(stepNames[0]).toBe("inbound-turn");
    expect(stepNames).not.toContain("talk-envelope");
    expect(stepNames).not.toContain("mark-inbound-read");
    expect(stepNames).not.toContain("prepare-turn");
    expect(stepNames).not.toContain("generate-reply");
    expect(vi.mocked(logger.info)).toHaveBeenCalledWith(
      "inbound.handled",
      expect.objectContaining({
        conversationId: "conv-1",
        mode: "provider_dm",
        class: "fast_talk",
      }),
    );
  });

  it("provider_dm logs write when a hard-write tool ran inside the talk envelope", async () => {
    vi.mocked(resolveContext).mockResolvedValue(
      Object.freeze({
        ...CTX,
        mode: "provider_dm" as const,
        role: "provider" as const,
      }),
    );
    vi.mocked(runProviderAgent).mockResolvedValue({
      text: "Draft is ready.",
      toolCalls: [{ id: "t1", name: "draft_quote", input: {}, result: "ok" }],
    });

    const handler = getHandler();
    await handler({ event: BASE_EVENT, step: makeStep() });

    expect(vi.mocked(logger.info)).toHaveBeenCalledWith(
      "inbound.handled",
      expect.objectContaining({
        conversationId: "conv-1",
        mode: "provider_dm",
        class: "write",
      }),
    );
  });

  it("customer_group talk path uses one envelope before send and stops typing on send", async () => {
    const order: string[] = [];
    vi.mocked(startTypingPulse).mockReturnValue(() => {
      order.push("stopTyping");
    });
    vi.mocked(prisma.conversation.update).mockImplementation((async () => {
      order.push("finalize");
      return {} as never;
    }) as unknown as typeof prisma.conversation.update);
    vi.mocked(resolveContext).mockResolvedValue(
      Object.freeze({ ...CTX, mode: "customer_group" as const }),
    );
    vi.mocked(runCustomerGroupAgent).mockResolvedValue({
      text: "Deck wash is $45/hr.",
      toolCalls: [],
    });

    const step = makeStep();
    const handler = getHandler();
    const result = await handler({
      event: {
        data: {
          ...BASE_EVENT.data,
          isGroup: true,
          groupId: "grp-abc",
        },
      } as typeof BASE_EVENT,
      step,
    });

    const stepNames = step.run.mock.calls.map((c) => c[0] as string);
    expect(stepNames[0]).toBe("inbound-turn");
    expect(stepNames).not.toContain("persist-inbound");
    expect(stepNames).not.toContain("prepare-turn");
    expect(stepNames).not.toContain("generate-reply");
    expect(stepNames).not.toContain("send-reply");
    expect(stepNames).not.toContain("persist-outbound");
    expect(result).toEqual({ ok: true, sentMessageSid: "outbound-sid" });
    expect(order[0]).toBe("stopTyping");
    expect(order).toContain("finalize");
  });

  it("customer_group mid-turn send persists each bubble and does not resend bubble 1", async () => {
    vi.mocked(resolveContext).mockResolvedValue(
      Object.freeze({ ...CTX, mode: "customer_group" as const }),
    );
    vi.mocked(runCustomerGroupAgent).mockImplementation(
      async (_ctx, _body, groupCtx) => {
        await groupCtx.onThreadSend?.("Deck wash is $45/hr.");
        return {
          text: "Deck wash is $45/hr.",
          toolCalls: [
            { id: "t1", name: "request_callback", input: {}, result: "ok" },
          ],
          threadSent: true,
        };
      },
    );

    const handler = getHandler();
    await handler({
      event: {
        data: {
          ...BASE_EVENT.data,
          isGroup: true,
          groupId: "grp-abc",
        },
      } as typeof BASE_EVENT,
      step: makeStep(),
    });

    expect(vi.mocked(blooioAdapter.send)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(blooioAdapter.send)).toHaveBeenCalledWith(
      expect.objectContaining({ body: "Deck wash is $45/hr." }),
    );
    const outbounds = vi
      .mocked(prisma.message.create)
      .mock.calls.filter(
        (c) =>
          (c[0] as { data: { direction: string } }).data.direction ===
          "outbound",
      );
    expect(outbounds).toHaveLength(1);
    expect(vi.mocked(prisma.conversation.update)).toHaveBeenCalled();
  });

  it("marks inbound read, starts typing, and pushes the provider for homeowner_dm", async () => {
    const handler = getHandler();
    await handler({ event: BASE_EVENT, step: makeStep() });

    expect(vi.mocked(startTypingPulse)).toHaveBeenCalledWith({
      fromPhoneE164: BASE_EVENT.data.to,
      chatId: BASE_EVENT.data.from,
    });
    expect(vi.mocked(blooioMarkAsRead)).toHaveBeenCalledWith({
      fromPhoneE164: BASE_EVENT.data.to,
      chatId: BASE_EVENT.data.from,
    });
    expect(vi.mocked(notifyVillage)).toHaveBeenCalledWith(
      expect.objectContaining({
        tenantId: "tenant-1",
        type: "message_received",
        data: expect.objectContaining({
          conversation_id: "conv-1",
          deepLink: "/inbox?thread=conv-1",
        }),
      }),
    );
  });

  it("unknown first inbound on the house line asks the fork and skips the homeowner agent", async () => {
    vi.mocked(resolveContext).mockResolvedValue(
      Object.freeze({
        ...CTX,
        tenantId: VILLAGE_HOUSE_TENANT_ID,
        mode: "homeowner_dm" as const,
      }),
    );

    const step = makeStep();
    const handler = getHandler();
    const result = await handler({
      event: { data: { ...BASE_EVENT.data, body: "hey can you help" } },
      step,
    });

    const stepNames = step.run.mock.calls.map((c) => c[0] as string);
    expect(stepNames[0]).toBe("inbound-turn");
    expect(stepNames).not.toContain("first-session-script");
    expect(stepNames).not.toContain("generate-reply");
    expect(vi.mocked(runHomeownerAgent)).not.toHaveBeenCalled();
    expect(result).toEqual({ ok: true, sentMessageSid: "outbound-sid" });
    expect(vi.mocked(blooioAdapter.send)).toHaveBeenCalledWith(
      expect.objectContaining({ body: formatFirstSessionForkBubbles() }),
    );
    expect(vi.mocked(prisma.conversationContext.create)).toHaveBeenCalledWith({
      data: {
        conversationId: "conv-1",
        collectedFacts: { [FIRST_SESSION_FACT_KEY]: "awaiting_role" },
        pendingAsks: [],
      },
    });
    expect(vi.mocked(logger.info)).toHaveBeenCalledWith(
      "inbound.handled",
      expect.objectContaining({
        conversationId: "conv-1",
        mode: "homeowner_dm",
        class: "script",
      }),
    );
  });

  it("unknown first inbound on iMessage sends a native poll instead of numbered SMS", async () => {
    vi.mocked(resolveContext).mockResolvedValue(
      Object.freeze({
        ...CTX,
        tenantId: VILLAGE_HOUSE_TENANT_ID,
        mode: "homeowner_dm" as const,
      }),
    );
    vi.mocked(blooioContactSupportsImessage).mockResolvedValue(true);
    vi.mocked(blooioSendPoll).mockResolvedValue({ ok: true, pollId: "poll_1" });

    const handler = getHandler();
    const result = await handler({
      event: { data: { ...BASE_EVENT.data, body: "hey can you help" } },
      step: makeStep(),
    });

    expect(result).toEqual({ ok: true, sentMessageSid: "poll_1" });
    expect(vi.mocked(blooioSendPoll)).toHaveBeenCalledWith({
      fromPhoneE164: BASE_EVENT.data.to,
      chatId: BASE_EVENT.data.from,
      title: FIRST_SESSION_POLL_TITLE,
      options: [
        FIRST_SESSION_OPTION_HOME_SERVICE,
        FIRST_SESSION_OPTION_NEED_WORK,
      ],
      idempotencyKey: "first-session-poll:conv-1",
    });
    // The question goes out as its own bubble before the poll.
    expect(vi.mocked(blooioAdapter.send)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(blooioAdapter.send)).toHaveBeenCalledWith(
      expect.objectContaining({ body: FIRST_SESSION_FORK_QUESTION }),
    );
    expect(
      vi.mocked(blooioAdapter.send).mock.invocationCallOrder[0],
    ).toBeLessThan(vi.mocked(blooioSendPoll).mock.invocationCallOrder[0]!);
    expect(vi.mocked(runHomeownerAgent)).not.toHaveBeenCalled();
  });

  it("first-session 1 asks what would help most, with no carousel or contact card, and never runs the homeowner agent", async () => {
    vi.mocked(resolveContext).mockResolvedValue(
      Object.freeze({
        ...CTX,
        tenantId: VILLAGE_HOUSE_TENANT_ID,
        mode: "homeowner_dm" as const,
      }),
    );
    vi.mocked(prisma.conversationContext.findUnique).mockResolvedValue({
      collectedFacts: { [FIRST_SESSION_FACT_KEY]: "awaiting_role" },
    } as never);

    const handler = getHandler();
    await handler({
      event: { data: { ...BASE_EVENT.data, body: "1" } },
      step: makeStep(),
    });

    expect(vi.mocked(runHomeownerAgent)).not.toHaveBeenCalled();
    expect(vi.mocked(blooioAdapter.sendContactCard)).not.toHaveBeenCalled();
    expect(vi.mocked(blooioAdapter.send)).toHaveBeenCalledWith(
      expect.objectContaining({
        body: expect.arrayContaining([
          expect.stringContaining("What would help most right now?"),
        ]),
      }),
    );
    expect(vi.mocked(prisma.conversationContext.update)).toHaveBeenCalledWith({
      where: { conversationId: "conv-1" },
      data: {
        collectedFacts: {
          [FIRST_SESSION_FACT_KEY]: "awaiting_path",
          __first_session_path_asked: true,
        },
      },
    });
  });

  describe("signup speed budget", () => {
    // Every step boundary is a round trip from Inngest back to Vercel, and
    // every Blooio call on the way is a network hop. These tests pin how much
    // of each a keyword signup pays before the person sees anything, so a
    // change that slows the first impression fails here instead of in prod.
    const HOUSE_CTX = Object.freeze({
      ...CTX,
      tenantId: VILLAGE_HOUSE_TENANT_ID,
      mode: "homeowner_dm" as const,
    });

    function recordTimeline() {
      const timeline: string[] = [];
      const step = {
        run: vi.fn(async (name: string, fn: () => unknown) => {
          timeline.push(`step:${name}`);
          return fn();
        }),
      };
      const mark = (label: string) => () => {
        timeline.push(label);
        return Promise.resolve({
          messageSid: `${label}-sid`,
          messageIds: [`${label}-sid`],
          status: "accepted" as const,
        });
      };
      vi.mocked(blooioAdapter.send).mockImplementation(mark("send"));
      vi.mocked(blooioAdapter.sendAttachments).mockImplementation(
        mark("carousel"),
      );
      vi.mocked(blooioAdapter.sendContactCard).mockImplementation(
        mark("contact-card"),
      );
      return { timeline, step };
    }

    beforeEach(() => {
      vi.mocked(resolveContext).mockResolvedValue(HOUSE_CTX);
      vi.mocked(getOrCreateSignupDraft).mockResolvedValue({
        id: "draft-1",
      } as never);
      // A brand-new number: no first-session state yet.
      vi.mocked(prisma.conversationContext.findUnique).mockResolvedValue(null);
    });

    it("WASH over iMessage starts text setup in 1 step with no capability lookup or carousel", async () => {
      const { timeline, step } = recordTimeline();
      const handler = getHandler();
      await handler({
        event: {
          data: { ...BASE_EVENT.data, body: "WASH", protocol: "imessage" },
        } as typeof BASE_EVENT,
        step,
      });

      const firstBubble = timeline.indexOf("send");
      expect(firstBubble).toBeGreaterThan(-1);
      expect(timeline.slice(0, firstBubble)).toEqual(["step:inbound-turn"]);
      // The setup bubbles leave in that one step; no pitch carousel or card.
      expect(timeline).not.toContain("carousel");
      expect(timeline).not.toContain("contact-card");
      expect(vi.mocked(blooioContactSupportsImessage)).not.toHaveBeenCalled();
      expect(vi.mocked(blooioMarkAsRead)).toHaveBeenCalledTimes(1);
    });

    it("JOIN answers with the welcome in 1 step and never starts a typing pulse", async () => {
      const { timeline, step } = recordTimeline();
      const handler = getHandler();
      await handler({
        event: {
          data: { ...BASE_EVENT.data, body: "JOIN", protocol: "imessage" },
        } as typeof BASE_EVENT,
        step,
      });

      const firstBubble = timeline.indexOf("send");
      expect(timeline.slice(0, firstBubble)).toEqual(["step:inbound-turn"]);
      // Bookkeeping only after the welcome is out.
      expect(
        timeline
          .slice(firstBubble + 1)
          .every((entry) => entry.startsWith("step:")),
      ).toBe(true);
      expect(timeline.slice(firstBubble + 1)).toContain(
        "step:touch-conversation",
      );
      // Scripted replies are instant; the webhook's typing bubble covers them.
      expect(vi.mocked(startTypingPulse)).not.toHaveBeenCalled();
    });

    it.each(["JOIN", "WASH"])(
      "hearts a %s signup text inside the first-session step, before the welcome",
      async (keyword) => {
        const { timeline, step } = recordTimeline();
        vi.mocked(blooioSendReaction).mockImplementation(async () => {
          timeline.push("heart");
          return { ok: true };
        });
        const handler = getHandler();
        await handler({
          event: {
            data: { ...BASE_EVENT.data, body: keyword, protocol: "imessage" },
          } as typeof BASE_EVENT,
          step,
        });

        const heart = timeline.indexOf("heart");
        expect(heart).toBeGreaterThan(
          timeline.indexOf("step:first-session-script"),
        );
        expect(heart).toBeLessThan(timeline.indexOf("send"));
        expect(vi.mocked(blooioSendReaction)).toHaveBeenCalledWith(
          BASE_EVENT.data.from,
          BASE_EVENT.data.messageSid,
          "love",
          { fromPhoneE164: BASE_EVENT.data.to },
        );
        // Recorded so the agent rate policy sees it later.
        expect(vi.mocked(prisma.message.create)).toHaveBeenCalledWith(
          expect.objectContaining({
            data: expect.objectContaining({
              body: "TAPBACK: love",
              blooioMessageSid: `tapback:${BASE_EVENT.data.messageSid}`,
            }),
          }),
        );
      },
    );

    it("does not heart a signup text from an SMS sender", async () => {
      const { step } = recordTimeline();
      const handler = getHandler();
      await handler({
        event: {
          data: { ...BASE_EVENT.data, body: "JOIN", protocol: "sms" },
        } as typeof BASE_EVENT,
        step,
      });
      expect(vi.mocked(blooioSendReaction)).not.toHaveBeenCalled();
    });

    it("the typing pulse runs only inside the agent step and is stopped there", async () => {
      vi.mocked(resolveContext).mockResolvedValue(CTX);
      const stops: Array<{ keepBubble?: boolean } | undefined> = [];
      let pulseStartedInStep: string | null = null;
      let currentStep: string | null = null;
      vi.mocked(startTypingPulse).mockImplementation(() => {
        pulseStartedInStep = currentStep;
        return (opts?: { keepBubble?: boolean }) => {
          stops.push(opts);
        };
      });
      const step = {
        run: vi.fn(async (name: string, fn: () => unknown) => {
          currentStep = name;
          try {
            return await fn();
          } finally {
            currentStep = null;
          }
        }),
      };

      const handler = getHandler();
      await handler({ event: BASE_EVENT, step });

      expect(vi.mocked(startTypingPulse)).toHaveBeenCalledTimes(1);
      expect(pulseStartedInStep).toBe("inbound-turn");
      expect(stops).toEqual([{ keepBubble: true }]);
    });
  });

  describe("fast path step layout", () => {
    // Pins the reply-latency budget: the only step boundary in front of the
    // first bubble is `inbound-turn`, and bookkeeping (outbound row, the
    // finalizeTurn spine) happens after the send.
    function recordTimeline() {
      const timeline: string[] = [];
      const step = {
        run: vi.fn(async (name: string, fn: () => unknown) => {
          timeline.push(`step:${name}`);
          return fn();
        }),
      };
      vi.mocked(blooioAdapter.send).mockImplementation(async () => {
        timeline.push("send");
        return {
          messageSid: `sid-${timeline.length}`,
          status: "accepted" as const,
        };
      });
      vi.mocked(prisma.message.create).mockImplementation((async (args: {
        data: { direction: string };
      }) => {
        timeline.push(`persist:${args.data.direction}`);
        return { id: `${args.data.direction}-row` };
      }) as unknown as typeof prisma.message.create);
      return { timeline, step };
    }

    function expectHotLayout(timeline: string[]) {
      const firstBubble = timeline.indexOf("send");
      expect(firstBubble).toBeGreaterThan(-1);
      expect(
        timeline.slice(0, firstBubble).filter((e) => e.startsWith("step:")),
      ).toEqual(["step:inbound-turn"]);
      expect(timeline.indexOf("persist:inbound")).toBeLessThan(firstBubble);
      expect(timeline.indexOf("persist:outbound")).toBeGreaterThan(firstBubble);
      expect(timeline.indexOf("step:touch-conversation")).toBeGreaterThan(
        firstBubble,
      );
    }

    it("homeowner_dm: resolve, persist, generate and send in one step; finalize after", async () => {
      const { timeline, step } = recordTimeline();
      await getHandler()({ event: BASE_EVENT, step });
      expectHotLayout(timeline);
      expect(vi.mocked(resolveContext)).toHaveBeenCalledOnce();
    });

    it("provider_dm talk turn: one step before the first bubble", async () => {
      vi.mocked(resolveContext).mockResolvedValue(
        Object.freeze({
          ...CTX,
          mode: "provider_dm" as const,
          role: "provider" as const,
        }),
      );
      vi.mocked(runProviderAgent).mockResolvedValue({
        text: "3 jobs today.",
        toolCalls: [],
      });
      const { timeline, step } = recordTimeline();
      await getHandler()({ event: BASE_EVENT, step });
      expectHotLayout(timeline);
    });

    it("customer_group talk turn: one step before the first bubble", async () => {
      vi.mocked(resolveContext).mockResolvedValue(
        Object.freeze({ ...CTX, mode: "customer_group" as const }),
      );
      vi.mocked(runCustomerGroupAgent).mockResolvedValue({
        text: "Deck wash is $45/hr.",
        toolCalls: [],
      });
      const { timeline, step } = recordTimeline();
      await getHandler()({
        event: {
          data: { ...BASE_EVENT.data, isGroup: true, groupId: "grp-abc" },
        } as typeof BASE_EVENT,
        step,
      });
      expectHotLayout(timeline);
    });

    it("first-session script: the fork goes out in the first step", async () => {
      vi.mocked(resolveContext).mockResolvedValue(
        Object.freeze({ ...CTX, tenantId: VILLAGE_HOUSE_TENANT_ID }),
      );
      const { timeline, step } = recordTimeline();
      await getHandler()({
        event: { data: { ...BASE_EVENT.data, body: "hey can you help" } },
        step,
      });
      expectHotLayout(timeline);
    });

    it("homeowner write turn keeps a durable checkpoint: send-reply is its own step", async () => {
      vi.mocked(runHomeownerAgent).mockResolvedValue({
        text: "Held Saturday at 11 for you.",
        toolCalls: [
          { id: "t1", name: "hold_calendar_slot", input: {}, result: "ok" },
        ],
      });
      const { timeline, step } = recordTimeline();
      const result = await getHandler()({ event: BASE_EVENT, step });

      const firstBubble = timeline.indexOf("send");
      expect(
        timeline.slice(0, firstBubble).filter((e) => e.startsWith("step:")),
      ).toEqual(["step:inbound-turn", "step:send-reply"]);
      expect(vi.mocked(runHomeownerAgent)).toHaveBeenCalledOnce();
      expect(result).toEqual({ ok: true, sentMessageSid: expect.any(String) });
    });

    it("the provider push and read receipt never hold up the reply", async () => {
      let releasePush!: () => void;
      let releaseRead!: () => void;
      vi.mocked(notifyVillage).mockImplementationOnce(
        () => new Promise<void>((resolve) => (releasePush = resolve)),
      );
      vi.mocked(blooioMarkAsRead).mockImplementationOnce(
        () => new Promise<void>((resolve) => (releaseRead = resolve)),
      );

      const run = getHandler()({ event: BASE_EVENT, step: makeStep() });
      await vi.waitFor(() =>
        expect(vi.mocked(blooioAdapter.send)).toHaveBeenCalled(),
      );
      expect(vi.mocked(notifyVillage)).toHaveBeenCalled();
      releasePush();
      releaseRead();
      await expect(run).resolves.toEqual({
        ok: true,
        sentMessageSid: "outbound-sid",
      });
    });
  });

  describe("retry safety", () => {
    it("a retried inbound-turn reuses its own inbound row and resends with the same key", async () => {
      // Attempt 0 persisted the inbound row, then failed before finishing.
      vi.mocked(prisma.message.create).mockImplementation((async (args: {
        data: { direction: string };
      }) => {
        if (args.data.direction === "inbound") {
          throw Object.assign(new Error("Unique constraint failed"), {
            code: "P2002",
          });
        }
        return { id: "outbound-row" };
      }) as unknown as typeof prisma.message.create);
      vi.mocked(prisma.message.findFirst).mockResolvedValue({
        id: "inbound-row",
      } as never);

      const handler = getHandler() as unknown as (args: {
        event: typeof BASE_EVENT;
        step: ReturnType<typeof makeStep>;
        attempt: number;
      }) => Promise<unknown>;
      const result = await handler({
        event: BASE_EVENT,
        step: makeStep(),
        attempt: 1,
      });

      // Not dropped as a duplicate of itself.
      expect(result).toEqual({ ok: true, sentMessageSid: "outbound-sid" });
      expect(vi.mocked(prisma.message.findFirst)).toHaveBeenCalledWith({
        where: { blooioMessageSid: BASE_EVENT.data.messageSid },
        select: { id: true },
      });
      // Same Idempotency-Key as attempt 0: Blooio replays, no second text.
      expect(vi.mocked(blooioAdapter.send)).toHaveBeenCalledWith(
        expect.objectContaining({
          idempotencyKey: `inbound-reply:${BASE_EVENT.data.messageSid}`,
        }),
      );
      expect(vi.mocked(inngest.send)).toHaveBeenCalledWith(
        expect.objectContaining({
          name: "comms/memory.extract",
          data: expect.objectContaining({ messageId: "inbound-row" }),
        }),
      );
    });

    it("the first attempt still drops a true duplicate", async () => {
      vi.mocked(prisma.message.findFirst).mockResolvedValue({
        id: "existing",
      } as never);
      const result = await getHandler()({
        event: BASE_EVENT,
        step: makeStep(),
      });
      expect(result).toEqual({ duplicate: true });
      expect(vi.mocked(blooioAdapter.send)).not.toHaveBeenCalled();
    });

    it("a replayed send reuses the outbound row instead of failing on its sid", async () => {
      vi.mocked(prisma.message.create).mockImplementation((async (args: {
        data: { direction: string };
      }) => {
        if (args.data.direction === "outbound") {
          throw Object.assign(new Error("Unique constraint failed"), {
            code: "P2002",
          });
        }
        return { id: "inbound-row" };
      }) as unknown as typeof prisma.message.create);
      vi.mocked(prisma.message.findFirst)
        .mockResolvedValueOnce(null) // dedupe
        .mockResolvedValueOnce({ id: "outbound-row" } as never);

      const step = makeStep();
      const result = await getHandler()({ event: BASE_EVENT, step });

      expect(result).toEqual({ ok: true, sentMessageSid: "outbound-sid" });
      const stepNames = step.run.mock.calls.map((c) => c[0] as string);
      expect(stepNames).not.toContain("persist-outbound");
    });

    it("an outbound write that fails after the send never re-runs the turn", async () => {
      let outboundWrites = 0;
      vi.mocked(prisma.message.create).mockImplementation((async (args: {
        data: { direction: string };
      }) => {
        if (args.data.direction === "outbound") {
          outboundWrites += 1;
          if (outboundWrites === 1) throw new Error("connection reset");
          return { id: "outbound-row" };
        }
        return { id: "inbound-row" };
      }) as unknown as typeof prisma.message.create);

      const step = makeStep();
      const result = await getHandler()({ event: BASE_EVENT, step });

      expect(result).toEqual({ ok: true, sentMessageSid: "outbound-sid" });
      const stepNames = step.run.mock.calls.map((c) => c[0] as string);
      // The hot step did not throw; the row is written by its own step.
      expect(stepNames.slice(0, 2)).toEqual([
        "inbound-turn",
        "persist-outbound",
      ]);
      expect(vi.mocked(runHomeownerAgent)).toHaveBeenCalledOnce();
      expect(vi.mocked(blooioAdapter.send)).toHaveBeenCalledOnce();
      expect(outboundWrites).toBe(2);
    });
  });

  it("a prospect's next text runs the prospect agent, not the homeowner agent or pivot", async () => {
    vi.mocked(resolveContext).mockResolvedValue(
      Object.freeze({
        ...CTX,
        tenantId: VILLAGE_HOUSE_TENANT_ID,
        mode: "homeowner_dm" as const,
      }),
    );
    vi.mocked(prisma.conversationContext.findUnique).mockResolvedValue({
      collectedFacts: { [FIRST_SESSION_FACT_KEY]: "prospect" },
    } as never);
    vi.mocked(getOrCreateSignupDraft).mockResolvedValue({
      id: "draft-1",
    } as never);
    vi.mocked(runProspectAgent).mockResolvedValue({
      text: "What's your business called?",
      toolCalls: [],
    });

    const handler = getHandler();
    await handler({
      event: {
        data: { ...BASE_EVENT.data, body: "I need to quote a mulch job" },
      },
      step: makeStep(),
    });

    expect(vi.mocked(getOrCreateSignupDraft)).toHaveBeenCalledWith({
      phoneE164: BASE_EVENT.data.from,
      conversationId: "conv-1",
    });
    expect(vi.mocked(runProspectAgent)).toHaveBeenCalledWith(
      expect.objectContaining({ conversationId: "conv-1" }),
      "I need to quote a mulch job",
      "draft-1",
      // 1:1 iMessage prospect turns can tapback too.
      { onTapback: expect.any(Function) },
    );
    expect(vi.mocked(runHomeownerAgent)).not.toHaveBeenCalled();
    expect(vi.mocked(blooioAdapter.send)).toHaveBeenCalledWith(
      expect.objectContaining({ body: "What's your business called?" }),
    );
  });

  describe("JOIN business name (conversation fab92ba1, Oct 27 2026)", () => {
    const HOUSE_CTX = Object.freeze({
      ...CTX,
      tenantId: VILLAGE_HOUSE_TENANT_ID,
      mode: "homeowner_dm" as const,
    });

    beforeEach(() => {
      vi.mocked(resolveContext).mockResolvedValue(HOUSE_CTX);
      vi.mocked(getOrCreateSignupDraft).mockResolvedValue({
        id: "draft-1",
      } as never);
    });

    it("scripts the reply to the business name and never runs an agent", async () => {
      vi.mocked(prisma.conversationContext.findUnique).mockResolvedValue({
        collectedFacts: {
          [FIRST_SESSION_FACT_KEY]: "awaiting_join_business",
          __first_session_join: true,
        },
      } as never);

      const handler = getHandler();
      await handler({
        event: {
          data: {
            ...BASE_EVENT.data,
            body: "Nick\u2019s Pressure Washing & Co",
          },
        },
        step: makeStep(),
      });

      expect(vi.mocked(updateSignupDraft)).toHaveBeenCalledWith(
        { id: "draft-1" },
        { businessName: "Nick's Pressure Washing & Co" },
      );
      expect(vi.mocked(runProspectAgent)).not.toHaveBeenCalled();
      expect(vi.mocked(runHomeownerAgent)).not.toHaveBeenCalled();
      expect(vi.mocked(blooioAdapter.send)).toHaveBeenCalledWith(
        expect.objectContaining({ body: JOIN_BUSINESS_NAME_REPLY }),
      );
      expect(vi.mocked(prisma.conversationContext.update)).toHaveBeenCalledWith(
        {
          where: { conversationId: "conv-1" },
          data: {
            collectedFacts: expect.objectContaining({
              [FIRST_SESSION_FACT_KEY]: "prospect",
            }),
          },
        },
      );
    });

    it("still replies when the prospect agent returns no text", async () => {
      vi.mocked(prisma.conversationContext.findUnique).mockResolvedValue({
        collectedFacts: { [FIRST_SESSION_FACT_KEY]: "prospect" },
      } as never);
      vi.mocked(runProspectAgent).mockResolvedValue({
        text: null,
        toolCalls: [],
      });

      const handler = getHandler();
      const result = await handler({
        event: {
          data: {
            ...BASE_EVENT.data,
            body: "Nick\u2019s Pressure Washing & Co",
          },
        },
        step: makeStep(),
      });

      expect(result).not.toEqual({ silent: true });
      expect(vi.mocked(blooioAdapter.send)).toHaveBeenCalledWith(
        expect.objectContaining({ body: PROSPECT_FALLBACK_REPLY }),
      );
    });

    it("still replies when the homeowner agent is silent on the need-work handoff", async () => {
      vi.mocked(prisma.conversationContext.findUnique).mockResolvedValue({
        collectedFacts: { [FIRST_SESSION_FACT_KEY]: "awaiting_role" },
      } as never);
      vi.mocked(runHomeownerAgent).mockResolvedValue({
        text: null,
        toolCalls: [],
      });

      const handler = getHandler();
      await handler({
        event: { data: { ...BASE_EVENT.data, body: "2" } },
        step: makeStep(),
      });

      expect(vi.mocked(runHomeownerAgent)).toHaveBeenCalledOnce();
      expect(vi.mocked(blooioAdapter.send)).toHaveBeenCalledWith(
        expect.objectContaining({
          body: FIRST_SESSION_HOMEOWNER_FALLBACK_REPLY,
        }),
      );
    });

    it("leaves ordinary homeowner silence alone", async () => {
      vi.mocked(prisma.conversationContext.findUnique).mockResolvedValue({
        collectedFacts: { [FIRST_SESSION_FACT_KEY]: "done" },
      } as never);
      vi.mocked(runHomeownerAgent).mockResolvedValue({
        text: null,
        toolCalls: [],
      });

      const handler = getHandler();
      const result = await handler({
        event: { data: { ...BASE_EVENT.data, body: "thanks!" } },
        step: makeStep(),
      });

      expect(result).toEqual({ silent: true });
      expect(vi.mocked(blooioAdapter.send)).not.toHaveBeenCalled();
    });
  });

  it("first-session 2 marks done and falls through to the homeowner agent same turn", async () => {
    vi.mocked(resolveContext).mockResolvedValue(
      Object.freeze({
        ...CTX,
        tenantId: VILLAGE_HOUSE_TENANT_ID,
        mode: "homeowner_dm" as const,
      }),
    );
    vi.mocked(prisma.conversationContext.findUnique).mockResolvedValue({
      collectedFacts: { [FIRST_SESSION_FACT_KEY]: "awaiting_role" },
    } as never);
    vi.mocked(runHomeownerAgent).mockResolvedValue({
      text: "What kind of work do you need?",
      toolCalls: [],
    });

    const step = makeStep();
    const handler = getHandler();
    await handler({
      event: { data: { ...BASE_EVENT.data, body: "2" } },
      step,
    });

    const stepNames = step.run.mock.calls.map((c) => c[0] as string);
    expect(stepNames[0]).toBe("inbound-turn");
    expect(stepNames).not.toContain("generate-reply");
    expect(vi.mocked(runHomeownerAgent)).toHaveBeenCalledOnce();
    expect(vi.mocked(runHomeownerAgent)).toHaveBeenCalledWith(
      expect.objectContaining({ tenantId: VILLAGE_HOUSE_TENANT_ID }),
      FIRST_SESSION_NEED_WORK_SEED,
      // No protocol on the event: tapbacks may be tried (most traffic is iMessage).
      { onTapback: expect.any(Function) },
    );
    expect(vi.mocked(blooioAdapter.send)).toHaveBeenCalledWith(
      expect.objectContaining({ body: "What kind of work do you need?" }),
    );
    expect(vi.mocked(prisma.conversationContext.update)).toHaveBeenCalledWith({
      where: { conversationId: "conv-1" },
      data: { collectedFacts: { [FIRST_SESSION_FACT_KEY]: "done" } },
    });
  });

  it("does not push the provider for their own provider_dm inbound", async () => {
    vi.mocked(resolveContext).mockResolvedValue(
      Object.freeze({
        ...CTX,
        mode: "provider_dm" as const,
        role: "provider" as const,
      }),
    );
    vi.mocked(runProviderAgent).mockResolvedValue({
      text: "Noted.",
      toolCalls: [],
    });

    const handler = getHandler();
    await handler({ event: BASE_EVENT, step: makeStep() });

    expect(vi.mocked(notifyVillage)).not.toHaveBeenCalled();
    expect(vi.mocked(blooioMarkAsRead)).toHaveBeenCalledOnce();
  });
});

describe("inbound.reply_latency", () => {
  const latencyLogs = () =>
    vi
      .mocked(logger.info)
      .mock.calls.filter(([msg]) => msg === "inbound.reply_latency");

  it("logs once when the reply is accepted, measured from webhookAt", async () => {
    const webhookAt = new Date(Date.now() - 3_000).toISOString();
    const handler = getHandler();
    await handler({
      event: { data: { ...BASE_EVENT.data, webhookAt } } as typeof BASE_EVENT,
      step: makeStep(),
    });

    expect(latencyLogs()).toHaveLength(1);
    const fields = latencyLogs()[0]![1] as Record<string, unknown>;
    expect(fields).toMatchObject({
      conversationId: "conv-1",
      mode: "homeowner_dm",
      turnClass: "fast_talk",
      outcome: "agent",
      webhookAt,
    });
    expect(fields.webhookToSendMs).toBeGreaterThanOrEqual(3_000);
  });

  it("logs a silent turn with outcome silent", async () => {
    vi.mocked(resolveContext).mockResolvedValue(
      Object.freeze({ ...CTX, mode: "customer_group" as const }),
    );

    const handler = getHandler();
    await handler({ event: BASE_EVENT, step: makeStep() });

    expect(latencyLogs()).toHaveLength(1);
    expect(latencyLogs()[0]![1]).toMatchObject({
      mode: "customer_group",
      outcome: "silent",
      webhookToSendMs: null,
    });
  });

  it("logs the first talk-envelope bubble for provider_dm", async () => {
    vi.mocked(resolveContext).mockResolvedValue(
      Object.freeze({
        ...CTX,
        mode: "provider_dm" as const,
        role: "provider" as const,
      }),
    );
    vi.mocked(runProviderAgent).mockResolvedValue({
      text: "Noted.",
      toolCalls: [],
    });

    const handler = getHandler();
    await handler({ event: BASE_EVENT, step: makeStep() });

    expect(latencyLogs()).toHaveLength(1);
    expect(latencyLogs()[0]![1]).toMatchObject({
      mode: "provider_dm",
      outcome: "agent",
    });
  });
});

describe("processInboundSms: agent tapbacks", () => {
  const PROVIDER_CTX = Object.freeze({
    ...CTX,
    mode: "provider_dm" as const,
    role: "provider" as const,
  });
  type TapbackOpt = {
    onTapback?: (r: "love" | "like" | "laugh") => Promise<void>;
  };

  it("homeowner tapback-only turn: sends the tapback, no text, no extra step", async () => {
    vi.mocked(runHomeownerAgent).mockImplementation(
      async (_ctx, _body, opts) => {
        await (opts as TapbackOpt | undefined)?.onTapback?.("love");
        return { text: null, toolCalls: [], reaction: "love" };
      },
    );

    const step = makeStep();
    const result = await getHandler()({
      event: {
        data: {
          ...BASE_EVENT.data,
          body: "thanks so much!",
          protocol: "imessage",
        },
      } as typeof BASE_EVENT,
      step,
    });

    expect(result).toEqual({ silent: true });
    expect(vi.mocked(blooioSendReaction)).toHaveBeenCalledWith(
      BASE_EVENT.data.from,
      BASE_EVENT.data.messageSid,
      "love",
      { fromPhoneE164: BASE_EVENT.data.to },
    );
    expect(vi.mocked(blooioAdapter.send)).not.toHaveBeenCalled();
    const stepNames = step.run.mock.calls.map((c) => c[0] as string);
    expect(stepNames).not.toContain("send-reply");
    expect(stepNames.filter((n) => n.includes("tapback"))).toEqual([]);
  });

  it("denies a second tapback in a row: the turn stays silent", async () => {
    vi.mocked(prisma.message.findMany).mockResolvedValue([
      { body: "TAPBACK: love", blooioMessageSid: "tapback:msg-000" },
    ] as never);
    vi.mocked(runHomeownerAgent).mockImplementation(
      async (_ctx, _body, opts) => {
        await (opts as TapbackOpt | undefined)?.onTapback?.("love");
        return { text: null, toolCalls: [], reaction: "love" };
      },
    );

    const result = await getHandler()({
      event: { data: { ...BASE_EVENT.data, body: "thx" } },
      step: makeStep(),
    });

    expect(result).toEqual({ silent: true });
    expect(vi.mocked(blooioSendReaction)).not.toHaveBeenCalled();
    expect(vi.mocked(blooioAdapter.send)).not.toHaveBeenCalled();
  });

  it("provider talk envelope: tapback lands before the text bubble", async () => {
    vi.mocked(resolveContext).mockResolvedValue(PROVIDER_CTX);
    const order: string[] = [];
    vi.mocked(blooioSendReaction).mockImplementation(async () => {
      order.push("tapback");
      return { ok: true };
    });
    vi.mocked(blooioAdapter.send).mockImplementation(async () => {
      order.push("send");
      return { messageSid: "outbound-sid", status: "accepted" as const };
    });
    vi.mocked(runProviderAgent).mockImplementation(
      async (_ctx, _body, opts) => {
        await (opts as TapbackOpt | undefined)?.onTapback?.("like");
        return {
          text: "Thursday at 9 is on the book.",
          toolCalls: [],
          reaction: "like",
        };
      },
    );

    await getHandler()({
      event: { data: { ...BASE_EVENT.data, body: "perfect, thursday works" } },
      step: makeStep(),
    });

    expect(order).toEqual(["tapback", "send"]);
  });

  it("does not offer tapbacks to an SMS sender", async () => {
    await getHandler()({
      event: {
        data: { ...BASE_EVENT.data, body: "thanks", protocol: "sms" },
      } as typeof BASE_EVENT,
      step: makeStep(),
    });
    expect(vi.mocked(runHomeownerAgent)).toHaveBeenCalledWith(
      expect.anything(),
      "thanks",
      { onTapback: undefined },
    );
  });
});
