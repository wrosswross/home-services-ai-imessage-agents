import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const mockConversationEventFindFirst = vi.hoisted(() => vi.fn());
const mockConversationEventCreate = vi.hoisted(() => vi.fn());
const mockActorFindUnique = vi.hoisted(() => vi.fn());
const mockChannelEndpointFindFirst = vi.hoisted(() => vi.fn());
const mockMessageCreate = vi.hoisted(() => vi.fn());
const mockTransportLedgerCreate = vi.hoisted(() => vi.fn());
const mockTransportLedgerUpdateMany = vi.hoisted(() => vi.fn());
const mockTransportLedgerCount = vi.hoisted(() => vi.fn());
const mockConversationUpdate = vi.hoisted(() => vi.fn());
const mockConversationCreate = vi.hoisted(() => vi.fn());
const mockConversationFindFirst = vi.hoisted(() => vi.fn());
const mockConversationParticipantCreate = vi.hoisted(() => vi.fn());
const mockBlooioSend = vi.hoisted(() => vi.fn());
const mockSendOutboundEmail = vi.hoisted(() => vi.fn());
const mockGetCustomerReachability = vi.hoisted(() => vi.fn());
const mockResolveGroupTarget = vi.hoisted(() => vi.fn());
const mockSendTextToCustomerTarget = vi.hoisted(() => vi.fn());

vi.mock("@/lib/prisma", () => ({
  prisma: {
    conversationEvent: {
      findFirst: mockConversationEventFindFirst,
      create: mockConversationEventCreate,
    },
    actor: { findUnique: mockActorFindUnique },
    channelEndpoint: { findFirst: mockChannelEndpointFindFirst },
    message: { create: mockMessageCreate },
    transportLedger: {
      create: mockTransportLedgerCreate,
      updateMany: mockTransportLedgerUpdateMany,
      count: mockTransportLedgerCount,
    },
    conversation: {
      update: mockConversationUpdate,
      create: mockConversationCreate,
      findFirst: mockConversationFindFirst,
    },
    conversationParticipant: { create: mockConversationParticipantCreate },
  },
}));

vi.mock("@/lib/channels/blooio/adapter", () => ({
  blooioAdapter: { send: mockBlooioSend },
}));

vi.mock("@/lib/channels/agentmail/outbound", () => ({
  sendOutboundEmail: mockSendOutboundEmail,
}));

vi.mock("@/lib/memory/reachability", () => ({
  getCustomerReachability: mockGetCustomerReachability,
}));

vi.mock("@/lib/delivery/customer-provider-group", () => ({
  resolveCustomerCoordinationSmsTarget: mockResolveGroupTarget,
  sendTextToCustomerTarget: mockSendTextToCustomerTarget,
}));

const mockQueueLeadActivity = vi.hoisted(() =>
  vi.fn(async (_data: { items: Array<{ by?: string }> }) => undefined),
);
vi.mock("@/lib/leads/lead-activity", () => ({ queueLeadActivity: mockQueueLeadActivity }));
vi.mock("@/lib/logger", () => ({
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

const mockLoadAndResolveSend = vi.hoisted(() => vi.fn());
const mockEnqueueDeferredSms = vi.hoisted(() => vi.fn());
vi.mock("@/lib/messaging/gate-customer-send", async () => {
  const actual = await vi.importActual<
    typeof import("@/lib/messaging/gate-customer-send")
  >("@/lib/messaging/gate-customer-send");
  return {
    ...actual,
    loadAndResolveSend: mockLoadAndResolveSend,
    enqueueDeferredSms: mockEnqueueDeferredSms,
  };
});

import { dispatchToCustomer } from "@/lib/delivery/dispatch-to-customer";

const BASE_OPTS = {
  tenantId: "tenant-1",
  customerActorId: "customer-actor-1",
  body: "Your appointment is confirmed.",
  idempotencyKey: "dispatch-key-1",
};

const SMS_REACH = {
  canSms: true,
  canEmail: true,
  channels: ["sms", "email"] as const,
  smsConversationId: "sms-conv-1",
  emailConversationId: "email-conv-1",
  smsPhoneE164: "+14045550100",
  smsBlockedReason: null,
};

const EMAIL_ONLY_REACH = {
  canSms: false,
  canEmail: true,
  channels: ["email"] as const,
  smsConversationId: null,
  emailConversationId: "email-conv-1",
  smsPhoneE164: null,
  smsBlockedReason: "no_phone" as const,
};

// Known contact with a phone on file but NO existing SMS thread.
const SMS_COLD_REACH = {
  canSms: true,
  canEmail: false,
  channels: ["sms"] as const,
  smsConversationId: null,
  emailConversationId: null,
  smsPhoneE164: "+14045550100",
  smsBlockedReason: null,
};

beforeEach(() => {
  vi.clearAllMocks();
  delete process.env.EVAL_MODE;

  mockConversationEventFindFirst.mockResolvedValue(null);
  mockConversationEventCreate.mockResolvedValue({ id: "evt-1" });
  mockGetCustomerReachability.mockResolvedValue(SMS_REACH);
  mockActorFindUnique.mockResolvedValue({
    phoneE164: "+14045550100",
    email: "karen@example.com",
    firstName: "Karen",
    lastName: "Smith",
  });
  mockChannelEndpointFindFirst.mockResolvedValue({ address: "+15550001111" });
  mockMessageCreate.mockResolvedValue({ id: "msg-1" });
  mockBlooioSend.mockResolvedValue({
    status: "accepted",
    messageSid: "SM123",
    error: null,
  });
  mockSendOutboundEmail.mockResolvedValue({
    status: "sent",
    messageId: "am-msg-1",
  });
  mockTransportLedgerCount.mockResolvedValue(0);
  mockConversationUpdate.mockResolvedValue({});
  mockConversationCreate.mockResolvedValue({ id: "cold-conv-1" });
  mockConversationParticipantCreate.mockResolvedValue({ id: "part-1" });
  // Default: no group available → documented 1:1 fallback.
  mockResolveGroupTarget.mockResolvedValue({
    chatId: "+14045550100",
    conversationId: null,
    isGroup: false,
    fromPhoneE164: "+15550001111",
    fallbackReason: "group_create_failed",
  });
  mockSendTextToCustomerTarget.mockResolvedValue({
    ok: true,
    messageSid: "SM-GROUP",
  });
});

afterEach(() => {
  delete process.env.EVAL_MODE;
});

describe("dispatchToCustomer", () => {
  it("reports a sent text as a reply on the customer's lead", async () => {
    await dispatchToCustomer({ ...BASE_OPTS, leadActor: "owner" });
    expect(mockQueueLeadActivity).toHaveBeenCalledWith({
      tenantId: BASE_OPTS.tenantId,
      customerActorId: BASE_OPTS.customerActorId,
      phoneE164: null,
      items: [
        expect.objectContaining({
          direction: "outbound",
          by: "owner",
          text: BASE_OPTS.body,
          key: `dispatch:${BASE_OPTS.idempotencyKey}`,
        }),
      ],
    });
  });

  it("credits an untagged text (a reminder, a quote) to the owner, not Vinny", async () => {
    await dispatchToCustomer(BASE_OPTS);
    expect(mockQueueLeadActivity.mock.calls[0]?.[0].items[0]).toMatchObject({ by: "owner" });
  });

  it("does not report a text that did not go out", async () => {
    mockGetCustomerReachability.mockResolvedValueOnce({ ...SMS_COLD_REACH, canSms: false, channels: [] });
    await dispatchToCustomer(BASE_OPTS);
    expect(mockQueueLeadActivity).not.toHaveBeenCalled();
  });

  it("prefers customer_group when resolveCustomerCoordinationSmsTarget returns a group", async () => {
    mockResolveGroupTarget.mockResolvedValueOnce({
      chatId: "grp-abc",
      conversationId: "group-conv-1",
      isGroup: true,
      fromPhoneE164: "+15550001111",
    });

    const result = await dispatchToCustomer(BASE_OPTS);

    expect(result).toEqual({ ok: true, channel: "sms", messageId: "msg-1" });
    expect(mockSendTextToCustomerTarget).toHaveBeenCalledWith(
      expect.objectContaining({ chatId: "grp-abc", isGroup: true }),
      BASE_OPTS.body,
      expect.objectContaining({ idempotencyKey: BASE_OPTS.idempotencyKey }),
    );
    expect(mockMessageCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        conversationId: "group-conv-1",
        channel: "sms",
        body: BASE_OPTS.body,
      }),
      select: { id: true },
    });
    // Must not cold-start a homeowner_dm when a group exists.
    expect(mockConversationCreate).not.toHaveBeenCalled();
  });

  it("direct thread: sends one-on-one on that thread and never opens a group", async () => {
    const result = await dispatchToCustomer({
      ...BASE_OPTS,
      directConversationId: "direct-conv-1",
    });

    expect(result).toEqual({ ok: true, channel: "sms", messageId: "msg-1" });
    expect(mockResolveGroupTarget).not.toHaveBeenCalled();
    expect(mockSendTextToCustomerTarget).not.toHaveBeenCalled();
    expect(mockBlooioSend).toHaveBeenCalledWith({
      fromPhoneE164: "+15550001111",
      toPhoneE164: "+14045550100",
      body: BASE_OPTS.body,
    });
    expect(mockMessageCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({ conversationId: "direct-conv-1", body: BASE_OPTS.body }),
      select: { id: true },
    });
    expect(mockConversationCreate).not.toHaveBeenCalled();
  });

  it("falls back to 1:1 SMS when group cannot be created", async () => {
    const result = await dispatchToCustomer(BASE_OPTS);

    expect(result).toEqual({ ok: true, channel: "sms", messageId: "msg-1" });
    expect(mockSendTextToCustomerTarget).not.toHaveBeenCalled();
    expect(mockBlooioSend).toHaveBeenCalledWith({
      fromPhoneE164: "+15550001111",
      toPhoneE164: "+14045550100",
      body: BASE_OPTS.body,
    });
    expect(mockSendOutboundEmail).not.toHaveBeenCalled();
    expect(mockConversationEventCreate).toHaveBeenCalledOnce();
  });

  it("sends via email when only email is reachable", async () => {
    mockGetCustomerReachability.mockResolvedValueOnce(EMAIL_ONLY_REACH);

    const result = await dispatchToCustomer({
      ...BASE_OPTS,
      subject: "Schedule update",
    });

    expect(result).toEqual({ ok: true, channel: "email", messageId: "msg-1" });
    expect(mockSendOutboundEmail).toHaveBeenCalledWith(
      expect.objectContaining({
        tenantId: BASE_OPTS.tenantId,
        toEmail: "karen@example.com",
        subject: "Schedule update",
        bodyText: BASE_OPTS.body,
        conversationId: "email-conv-1",
      }),
    );
    expect(mockBlooioSend).not.toHaveBeenCalled();
    expect(mockResolveGroupTarget).not.toHaveBeenCalled();
  });

  it("cold-starts a homeowner_dm when group fails and no prior SMS thread exists", async () => {
    mockGetCustomerReachability.mockResolvedValueOnce(SMS_COLD_REACH);

    const result = await dispatchToCustomer(BASE_OPTS);

    expect(result).toEqual({ ok: true, channel: "sms", messageId: "msg-1" });
    expect(mockConversationCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        tenantId: BASE_OPTS.tenantId,
        mode: "homeowner_dm",
        channels: ["sms"],
        primaryChannel: "sms",
      }),
      select: { id: true },
    });
    expect(mockConversationParticipantCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        conversationId: "cold-conv-1",
        actorId: BASE_OPTS.customerActorId,
        role: "homeowner",
        phoneE164: "+14045550100",
      }),
    });
    expect(mockBlooioSend).toHaveBeenCalledWith({
      fromPhoneE164: "+15550001111",
      toPhoneE164: "+14045550100",
      body: BASE_OPTS.body,
    });
  });

  it("returns customer_unreachable when no channels are available", async () => {
    mockGetCustomerReachability.mockResolvedValueOnce({
      canSms: false,
      canEmail: false,
      channels: [],
      smsConversationId: null,
      emailConversationId: null,
    });

    const result = await dispatchToCustomer(BASE_OPTS);

    expect(result).toEqual({ ok: false, reason: "customer_unreachable" });
    expect(mockBlooioSend).not.toHaveBeenCalled();
    expect(mockSendOutboundEmail).not.toHaveBeenCalled();
    expect(mockMessageCreate).not.toHaveBeenCalled();
  });

  it("returns cached result on second call with same idempotency key", async () => {
    mockConversationEventFindFirst
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({
        metadata: {
          dispatchIdempotencyKey: BASE_OPTS.idempotencyKey,
          channel: "sms",
          messageId: "cached-msg-1",
        },
      });

    const first = await dispatchToCustomer(BASE_OPTS);
    const second = await dispatchToCustomer(BASE_OPTS);

    expect(first).toEqual({ ok: true, channel: "sms", messageId: "msg-1" });
    expect(second).toEqual({
      ok: true,
      channel: "sms",
      messageId: "cached-msg-1",
    });
    expect(mockBlooioSend).toHaveBeenCalledOnce();
    expect(mockConversationEventCreate).toHaveBeenCalledOnce();
  });

  it("in EVAL_MODE persists message without calling external adapters", async () => {
    process.env.EVAL_MODE = "1";

    const result = await dispatchToCustomer(BASE_OPTS);

    expect(result).toEqual({ ok: true, channel: "sms", messageId: "msg-1" });
    expect(mockBlooioSend).not.toHaveBeenCalled();
    expect(mockSendTextToCustomerTarget).not.toHaveBeenCalled();
    expect(mockSendOutboundEmail).not.toHaveBeenCalled();
    expect(mockMessageCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        conversationId: "sms-conv-1",
        channel: "sms",
        blooioMessageSid: `eval-dispatch:${BASE_OPTS.idempotencyKey}`,
        body: BASE_OPTS.body,
      }),
      select: { id: true },
    });
    expect(mockConversationEventCreate).toHaveBeenCalledOnce();
  });

  it("blocks a previously ungated status text when resolveSend blocks", async () => {
    mockLoadAndResolveSend.mockResolvedValueOnce({
      outcome: "block",
      reason: "message_off",
      channels: [],
    });

    const result = await dispatchToCustomer({
      ...BASE_OPTS,
      messageType: "statusUpdates",
      customerPhone: "+14045550100",
    });

    expect(result).toEqual({ ok: false, reason: "message_off" });
    expect(mockSendTextToCustomerTarget).not.toHaveBeenCalled();
    expect(mockBlooioSend).not.toHaveBeenCalled();
  });

  it("defers a previously ungated status text during quiet hours", async () => {
    const sendAt = new Date("2026-01-15T12:00:00.000Z");
    mockLoadAndResolveSend.mockResolvedValueOnce({
      outcome: "defer",
      reason: "quiet_hours_deferred",
      channels: ["text"],
      sendAt,
    });
    mockEnqueueDeferredSms.mockResolvedValueOnce({ queueItemId: "q-status" });

    const result = await dispatchToCustomer({
      ...BASE_OPTS,
      messageType: "statusUpdates",
      customerPhone: "+14045550100",
    });

    expect(result).toEqual({
      ok: true,
      channel: "sms",
      messageId: "q-status",
      queued: true,
      sendAt: sendAt.toISOString(),
    });
    expect(mockEnqueueDeferredSms).toHaveBeenCalledOnce();
    expect(mockSendTextToCustomerTarget).not.toHaveBeenCalled();
  });

  it("skips SMS when the resolver closed text but left email open", async () => {
    mockLoadAndResolveSend.mockResolvedValueOnce({
      outcome: "send",
      reason: "allowed",
      channels: ["email"],
    });

    const result = await dispatchToCustomer({
      ...BASE_OPTS,
      channelPreference: "sms",
      messageType: "paymentReminders",
      customerPhone: "+14045550100",
    });

    expect(result).toEqual({ ok: false, reason: "no_channel" });
    expect(mockSendTextToCustomerTarget).not.toHaveBeenCalled();
  });
});
