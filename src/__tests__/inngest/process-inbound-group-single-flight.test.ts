// Group talk turns: one in-flight lock holder, later senders fold in.
// Replay of the 2026-09-11 customer_group double-reply incident.

import { beforeEach, describe, expect, it, vi } from "vitest";
// These tests cover locking and folding, not who may speak (group-reply-policy tests do).
vi.mock("@/lib/group/group-reply-policy", () => ({
  applyGroupReplyPolicy: async () => ({ proceed: true, reason: "test" }),
  groupRowsNeedingReply: async (_ctx: unknown, rows: unknown[]) => rows,
}));
vi.mock("@/lib/gateway/deps", async () =>
  (await import("@/__tests__/helpers/gateway-memory")).gatewayDepsModuleMock(),
);

const mockAcquireGroupTurnLock = vi.hoisted(() => vi.fn());
const mockReleaseGroupTurnLock = vi.hoisted(() => vi.fn());
const mockFindUnansweredGroupInboundsSince = vi.hoisted(() => vi.fn());

vi.mock("@/lib/group/turn-lock", () => ({
  acquireGroupTurnLock: mockAcquireGroupTurnLock,
  releaseGroupTurnLock: mockReleaseGroupTurnLock,
  findUnansweredGroupInboundsSince: mockFindUnansweredGroupInboundsSince,
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    message: {
      findFirst: vi.fn(),
      findUnique: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
      findMany: vi.fn(),
    },
    messageAttachment: { create: vi.fn() },
    conversation: { update: vi.fn(), findFirst: vi.fn(), findUnique: vi.fn() },
    conversationNeed: { findFirst: vi.fn().mockResolvedValue(null), update: vi.fn() },
    conversationContext: {
      findUnique: vi.fn().mockResolvedValue(null),
      update: vi.fn(),
      create: vi.fn(),
    },
    conversationEvent: { create: vi.fn() },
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
  blooioAdapter: { send: vi.fn(), drain: vi.fn() },
}));

vi.mock("@/lib/channels/blooio/v2-resources", () => ({
  blooioContactSupportsImessage: vi.fn().mockResolvedValue(false),
  blooioSendPoll: vi.fn().mockResolvedValue({ ok: false, pollId: null }),
}));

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
  const actual = await importOriginal<typeof import("@/lib/messaging/gate-customer-send")>();
  return {
    ...actual,
    inboundReplyMaySend: vi.fn().mockResolvedValue(true),
  };
});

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

vi.mock("@/agents/crew/run", () => ({
  runCrewAgent: vi.fn(),
}));

vi.mock("@/lib/group/setup", () => ({
  getGroupSetupState: vi.fn().mockResolvedValue("done"),
  isGroupSetupNeeded: vi.fn().mockResolvedValue(false),
  beginGroupSetup: vi.fn().mockResolvedValue(undefined),
  markGroupSetupDone: vi.fn().mockResolvedValue(undefined),
  handleGroupSetupAnswer: vi.fn().mockResolvedValue({ text: "Got it.", toolCalls: [] }),
}));

vi.mock("@/lib/inbox/task-sync", () => ({
  syncProviderTurnToTask: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@/lib/inbox/create-inbox-task", () => ({
  createInboxTask: vi.fn().mockResolvedValue({ ok: true, taskId: "task-1", created: true }),
}));

vi.mock("@/lib/inbox/task-lifecycle", () => ({
  reopenInboxTask: vi.fn().mockResolvedValue({ ok: false, reason: "task_not_found" }),
}));

vi.mock("@/lib/locale/preferred-language", () => ({
  refreshDetectedConversationLanguage: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("@/lib/crew/attach-inbound-photos", () => ({
  attachInboundCrewPhotos: vi.fn().mockResolvedValue({ attached: 0, dispatchId: null }),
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
import { runCustomerGroupAgent } from "@/agents/customer-group/run";
import { runProviderAgent } from "@/agents/provider/run";
import { processInboundSms } from "@/inngest/functions/process-inbound";
import { logger } from "@/lib/logger";
import { inngest } from "@/lib/inngest";

const GROUP_ID = "grp_fb05829ff6a945fa";
const CONVERSATION_ID = "5a3e0000-0000-4000-8000-000000000002";
const TENANT_ID = "5a3e0000-0000-4000-8000-000000000010";
const VILLAGE_PHONE = "+14041000005";
const FOUNDER_PHONE = "+14041000006";
const REMY_PHONE = "+14151000001";

const GREETING_SNIPPET = "I'm Village, the AI assistant";

const GROUP_CTX = Object.freeze({
  conversationId: CONVERSATION_ID,
  mode: "customer_group" as const,
  channel: "sms" as const,
  tenantId: TENANT_ID,
  actorId: "actor-owner",
  role: "provider" as const,
  participants: Object.freeze([
    { actorId: "actor-owner", role: "provider" as const, name: "Avery" },
    { actorId: "actor-remy", role: "homeowner" as const, name: "Remy" },
  ]),
  scopedToProviderProfileId: null,
});

const FOUNDER_INTRO =
  "Hey Remy, this is Avery from Avery's Home Services. Nice meeting you earlier today, I'm connecting you with my assistant Village to get things booked";
const REMY_VCARD =
  "[document: https://bucket.blooio.com/api-attachments/x.vcf (text/vcard)]";
const REMY_1PM =
  "Avery says he can make 1pm work, so next week afternoons please!";
const FOUNDER_1PM = "I can make 1pm work.";

function makeStep() {
  return {
    run: vi.fn(async (_name: string, fn: () => unknown) => fn()),
  };
}

function getHandler() {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return (processInboundSms as any)["fn"] as (args: {
    event: { data: Record<string, unknown> };
    step: ReturnType<typeof makeStep>;
  }) => Promise<unknown>;
}

function groupEvent(opts: {
  messageSid: string;
  from: string;
  body: string;
  receivedAt: string;
  actorId: string;
  role: "provider" | "homeowner";
}) {
  return {
    data: {
      messageSid: opts.messageSid,
      from: opts.from,
      to: VILLAGE_PHONE,
      body: opts.body,
      receivedAt: opts.receivedAt,
      isGroup: true,
      groupId: GROUP_ID,
      participants: [
        { identifier: FOUNDER_PHONE, name: "Avery" },
        { identifier: REMY_PHONE, name: "Remy" },
      ],
    },
  };
}

function ctxFor(actorId: string, role: "provider" | "homeowner") {
  return Object.freeze({
    ...GROUP_CTX,
    actorId,
    role,
  });
}

function sendBodies(): string[] {
  return vi.mocked(blooioAdapter.send).mock.calls.map((call) => {
    const arg = call[0] as { body?: unknown; toPhoneE164?: string };
    return typeof arg.body === "string" ? arg.body : JSON.stringify(arg.body);
  });
}

function outboundCreates(): unknown[] {
  return vi.mocked(prisma.message.create).mock.calls.filter(
    (call) =>
      (call[0] as { data: { direction: string } }).data.direction === "outbound",
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  mockAcquireGroupTurnLock.mockReset();
  mockReleaseGroupTurnLock.mockReset();
  mockFindUnansweredGroupInboundsSince.mockReset();
  mockReleaseGroupTurnLock.mockResolvedValue(undefined);
  mockFindUnansweredGroupInboundsSince.mockResolvedValue([]);
  vi.mocked(prisma.message.findFirst).mockResolvedValue(null);
  vi.mocked(prisma.message.create).mockResolvedValue({ id: "new-msg" } as never);
  vi.mocked(prisma.message.update).mockResolvedValue({ id: "new-msg" } as never);
  vi.mocked(prisma.message.findMany).mockResolvedValue([]);
  vi.mocked(prisma.conversation.update).mockResolvedValue({} as never);
  vi.mocked(prisma.conversation.findUnique).mockResolvedValue({
    linkedProviderProfileId: null,
  } as never);
  vi.mocked(blooioAdapter.send).mockResolvedValue({
    messageSid: "outbound-sid",
    status: "accepted",
  });
  vi.mocked(runCustomerGroupAgent).mockResolvedValue({
    text: `Hey you guys, ${GREETING_SNIPPET} for Avery's Home Services. How can I help?`,
    toolCalls: [],
  });
});

describe("processInboundSms group single-flight", () => {
  it("fixture 1: overlapping Avery intro + Remy vCard produce one greeting send", async () => {
    mockAcquireGroupTurnLock
      .mockResolvedValueOnce({ acquired: true, token: "lock-will" })
      .mockResolvedValueOnce({ acquired: false });

    const handler = getHandler();

    vi.mocked(resolveContext).mockResolvedValueOnce(
      ctxFor("actor-owner", "provider"),
    );
    const first = await handler({
      event: groupEvent({
        messageSid: "sid-founder-intro",
        from: FOUNDER_PHONE,
        body: FOUNDER_INTRO,
        receivedAt: "2026-09-11T16:28:06.000Z",
        actorId: "actor-owner",
        role: "provider",
      }),
      step: makeStep(),
    });

    vi.mocked(resolveContext).mockResolvedValueOnce(
      ctxFor("actor-remy", "homeowner"),
    );
    const second = await handler({
      event: groupEvent({
        messageSid: "sid-remy-vcard",
        from: REMY_PHONE,
        body: REMY_VCARD,
        receivedAt: "2026-09-11T16:28:13.000Z",
        actorId: "actor-remy",
        role: "homeowner",
      }),
      step: makeStep(),
    });

    expect(first).toEqual({ ok: true, sentMessageSid: "outbound-sid" });
    expect(second).toEqual({
      silent: true,
      reason: "folded_into_inflight_turn",
    });
    expect(vi.mocked(blooioAdapter.send)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(blooioAdapter.send)).toHaveBeenCalledWith(
      expect.objectContaining({ toPhoneE164: GROUP_ID }),
    );
    const greetingHits = sendBodies().join("\n").split(GREETING_SNIPPET).length - 1;
    expect(greetingHits).toBe(1);
    expect(outboundCreates()).toHaveLength(1);
    expect(vi.mocked(runCustomerGroupAgent)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(logger.info)).toHaveBeenCalledWith(
      "group_turn.folded",
      expect.objectContaining({
        conversationId: CONVERSATION_ID,
        messageSid: "sid-remy-vcard",
      }),
    );
    expect(mockReleaseGroupTurnLock).toHaveBeenCalledWith(
      CONVERSATION_ID,
      "lock-will",
    );
  });

  it("fixture 2: folded inbound after snapshot yields one follow-up generate and send", async () => {
    mockAcquireGroupTurnLock
      .mockResolvedValueOnce({ acquired: true, token: "lock-remy" })
      .mockResolvedValueOnce({ acquired: false });
    mockFindUnansweredGroupInboundsSince
      .mockResolvedValueOnce([
        {
          id: "in-founder-1pm",
          blooioMessageSid: "sid-founder-1pm",
          body: FOUNDER_1PM,
          createdAt: new Date("2026-09-11T16:32:38.000Z"),
        },
      ])
      .mockResolvedValue([]);

    vi.mocked(runCustomerGroupAgent)
      .mockResolvedValueOnce({
        text: "Which afternoon next week works for you?",
        toolCalls: [],
      })
      .mockResolvedValueOnce({
        text: "I've flagged Avery so he can confirm 1pm.",
        toolCalls: [],
      });

    const handler = getHandler();

    vi.mocked(resolveContext).mockResolvedValueOnce(
      ctxFor("actor-remy", "homeowner"),
    );
    const first = await handler({
      event: groupEvent({
        messageSid: "sid-remy-1pm",
        from: REMY_PHONE,
        body: REMY_1PM,
        receivedAt: "2026-09-11T16:32:35.000Z",
        actorId: "actor-remy",
        role: "homeowner",
      }),
      step: makeStep(),
    });

    const generateCountAfterHolder = vi.mocked(runCustomerGroupAgent).mock.calls
      .length;
    const sendCountAfterHolder = vi.mocked(blooioAdapter.send).mock.calls.length;

    vi.mocked(resolveContext).mockResolvedValueOnce(
      ctxFor("actor-owner", "provider"),
    );
    const second = await handler({
      event: groupEvent({
        messageSid: "sid-founder-1pm",
        from: FOUNDER_PHONE,
        body: FOUNDER_1PM,
        receivedAt: "2026-09-11T16:32:38.000Z",
        actorId: "actor-owner",
        role: "provider",
      }),
      step: makeStep(),
    });

    expect(first).toEqual({ ok: true, sentMessageSid: "outbound-sid" });
    expect(second).toEqual({
      silent: true,
      reason: "folded_into_inflight_turn",
    });
    expect(generateCountAfterHolder).toBe(2);
    expect(sendCountAfterHolder).toBe(2);
    expect(vi.mocked(runCustomerGroupAgent)).toHaveBeenCalledTimes(2);
    expect(vi.mocked(blooioAdapter.send)).toHaveBeenCalledTimes(2);
    expect(vi.mocked(blooioAdapter.send).mock.calls[1]?.[0]).toEqual(
      expect.objectContaining({
        toPhoneE164: GROUP_ID,
        idempotencyKey: "group-turn-followup:sid-founder-1pm",
      }),
    );
    expect(outboundCreates()).toHaveLength(2);
  });

  it("provider_dm never calls acquireGroupTurnLock", async () => {
    vi.mocked(resolveContext).mockResolvedValue(
      Object.freeze({
        conversationId: "conv-dm",
        mode: "provider_dm" as const,
        channel: "sms" as const,
        tenantId: TENANT_ID,
        actorId: "actor-owner",
        role: "provider" as const,
        participants: Object.freeze([
          { actorId: "actor-owner", role: "provider" as const, name: "Avery" },
        ]),
        scopedToProviderProfileId: null,
      }),
    );
    vi.mocked(runProviderAgent).mockResolvedValue({
      text: "3 jobs today.",
      toolCalls: [],
    });

    const handler = getHandler();
    const result = await handler({
      event: {
        data: {
          messageSid: "sid-dm",
          from: FOUNDER_PHONE,
          to: VILLAGE_PHONE,
          body: "What's on today?",
          receivedAt: "2026-09-11T16:28:06.000Z",
          isGroup: false,
        },
      },
      step: makeStep(),
    });

    expect(result).toEqual({ ok: true, sentMessageSid: "outbound-sid" });
    expect(mockAcquireGroupTurnLock).not.toHaveBeenCalled();
    expect(mockReleaseGroupTurnLock).not.toHaveBeenCalled();
    expect(mockFindUnansweredGroupInboundsSince).not.toHaveBeenCalled();
  });

  describe("fold-drop race", () => {
    const FOLDED_ROW = {
      id: "in-remy-late",
      blooioMessageSid: "sid-remy-late",
      body: "Also can you do the side gate?",
      createdAt: new Date("2026-09-11T16:28:20.000Z"),
    };

    it("re-checks after release and re-queues a message that folded after the last pass", async () => {
      mockAcquireGroupTurnLock.mockResolvedValueOnce({ acquired: true, token: "lock-will" });
      // Follow-up passes see nothing; the row lands just before the release.
      mockFindUnansweredGroupInboundsSince
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([FOLDED_ROW]);
      vi.mocked(prisma.message.findUnique).mockResolvedValueOnce({
        authorActor: { phoneE164: REMY_PHONE },
      } as never);
      vi.mocked(resolveContext).mockResolvedValueOnce(ctxFor("actor-owner", "provider"));

      const result = await getHandler()({
        event: groupEvent({
          messageSid: "sid-founder-intro",
          from: FOUNDER_PHONE,
          body: FOUNDER_INTRO,
          receivedAt: "2026-09-11T16:28:06.000Z",
          actorId: "actor-owner",
          role: "provider",
        }),
        step: makeStep(),
      });

      expect(result).toEqual({ ok: true, sentMessageSid: "outbound-sid" });
      const releaseOrder = mockReleaseGroupTurnLock.mock.invocationCallOrder[0]!;
      const recheckOrder =
        mockFindUnansweredGroupInboundsSince.mock.invocationCallOrder[1]!;
      expect(recheckOrder).toBeGreaterThan(releaseOrder);
      expect(vi.mocked(inngest.send)).toHaveBeenCalledWith({
        id: "group-followup:sid-remy-late",
        name: "comms/inbound.sms",
        data: expect.objectContaining({
          messageSid: "sid-remy-late",
          from: REMY_PHONE,
          to: VILLAGE_PHONE,
          body: FOLDED_ROW.body,
          isGroup: true,
          groupId: GROUP_ID,
          followUp: true,
        }),
      });
    });

    it("does not re-queue when nothing folded in late", async () => {
      mockAcquireGroupTurnLock.mockResolvedValueOnce({ acquired: true, token: "lock-will" });
      vi.mocked(resolveContext).mockResolvedValueOnce(ctxFor("actor-owner", "provider"));

      await getHandler()({
        event: groupEvent({
          messageSid: "sid-founder-intro",
          from: FOUNDER_PHONE,
          body: FOUNDER_INTRO,
          receivedAt: "2026-09-11T16:28:06.000Z",
          actorId: "actor-owner",
          role: "provider",
        }),
        step: makeStep(),
      });

      const names = vi.mocked(inngest.send).mock.calls.map(
        (call) => (call[0] as { name: string }).name,
      );
      expect(names).not.toContain("comms/inbound.sms");
    });

    function followUpEvent() {
      return {
        data: {
          ...groupEvent({
            messageSid: FOLDED_ROW.blooioMessageSid,
            from: REMY_PHONE,
            body: FOLDED_ROW.body,
            receivedAt: FOLDED_ROW.createdAt.toISOString(),
            actorId: "actor-remy",
            role: "homeowner",
          }).data,
          followUp: true,
        },
      };
    }

    it("the follow-up run answers the folded row without dedupe or a second inbound row", async () => {
      mockAcquireGroupTurnLock.mockResolvedValueOnce({ acquired: true, token: "lock-remy" });
      vi.mocked(resolveContext).mockResolvedValueOnce(ctxFor("actor-remy", "homeowner"));
      vi.mocked(prisma.message.findFirst)
        .mockResolvedValueOnce({ id: FOLDED_ROW.id, createdAt: FOLDED_ROW.createdAt } as never)
        .mockResolvedValueOnce(null); // no outbound since the row

      const step = makeStep();
      const result = await getHandler()({ event: followUpEvent(), step });

      expect(result).toEqual({ ok: true, sentMessageSid: "outbound-sid" });
      expect(vi.mocked(prisma.message.findFirst).mock.calls[0]?.[0]).toEqual({
        where: { conversationId: CONVERSATION_ID, blooioMessageSid: FOLDED_ROW.blooioMessageSid },
        select: { id: true, createdAt: true },
      });
      const inboundCreates = vi.mocked(prisma.message.create).mock.calls.filter(
        (call) => (call[0] as { data: { direction: string } }).data.direction === "inbound",
      );
      expect(inboundCreates).toHaveLength(0);
      expect(vi.mocked(blooioAdapter.send)).toHaveBeenCalledWith(
        expect.objectContaining({
          toPhoneE164: GROUP_ID,
          idempotencyKey: `inbound-reply:${FOLDED_ROW.blooioMessageSid}`,
        }),
      );
      expect(step.run.mock.calls.map((c) => c[0])).not.toContain("dedupe-check");
    });

    it("the follow-up run stays silent when the folded sender's own run already answered", async () => {
      mockAcquireGroupTurnLock.mockResolvedValueOnce({ acquired: true, token: "lock-remy" });
      vi.mocked(resolveContext).mockResolvedValueOnce(ctxFor("actor-remy", "homeowner"));
      vi.mocked(prisma.message.findFirst)
        .mockResolvedValueOnce({ id: FOLDED_ROW.id, createdAt: FOLDED_ROW.createdAt } as never)
        .mockResolvedValueOnce({ id: "out-after" } as never);

      const result = await getHandler()({ event: followUpEvent(), step: makeStep() });

      expect(result).toEqual({ silent: true, reason: "follow_up_already_answered" });
      expect(vi.mocked(runCustomerGroupAgent)).not.toHaveBeenCalled();
      expect(vi.mocked(blooioAdapter.send)).not.toHaveBeenCalled();
      expect(mockReleaseGroupTurnLock).toHaveBeenCalledWith(CONVERSATION_ID, "lock-remy");
    });
  });
});
