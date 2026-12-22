import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
vi.mock("@/lib/gateway/deps", async () =>
  (await import("@/__tests__/helpers/gateway-memory")).gatewayDepsModuleMock(),
);

const mockResolveTarget = vi.hoisted(() => vi.fn());
const mockSendText = vi.hoisted(() => vi.fn());
const mockDeliverCustomerSms = vi.hoisted(() => vi.fn());
const mockSmsTransport = vi.hoisted(() =>
  vi.fn().mockResolvedValue({ status: "sent", messageId: "msg-1to1", externalId: null }),
);
const mockFindIdempotent = vi.hoisted(() => vi.fn());
const mockRecordIdempotent = vi.hoisted(() => vi.fn());
const mockActorUpsert = vi.hoisted(() => vi.fn());
const mockMessageCreate = vi.hoisted(() => vi.fn());
const mockTransportLedgerCreate = vi.hoisted(() => vi.fn());
const mockConversationEventCreate = vi.hoisted(() => vi.fn());
const mockConversationUpdate = vi.hoisted(() => vi.fn());
const mockConversationFindFirst = vi.hoisted(() => vi.fn());

vi.mock("@/lib/delivery/customer-provider-group", () => ({
  resolveCustomerCoordinationSmsTarget: mockResolveTarget,
  sendTextToCustomerTarget: mockSendText,
}));

vi.mock("@/lib/gateway/transport", () => ({
  sendSmsTransport: mockSmsTransport,
  sendEmailTransport: vi.fn(),
}));
vi.mock("@/lib/delivery/deliver-customer-sms", () => ({
  deliverCustomerSms: mockDeliverCustomerSms,
}));

vi.mock("@/lib/delivery/dispatch-idempotency", () => ({
  findIdempotentDispatch: mockFindIdempotent,
  recordIdempotentDispatch: mockRecordIdempotent,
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

vi.mock("@/lib/logger", () => ({
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    actor: { upsert: mockActorUpsert },
    message: { create: mockMessageCreate },
    transportLedger: { create: mockTransportLedgerCreate },
    conversationEvent: { create: mockConversationEventCreate },
    conversation: {
      update: mockConversationUpdate,
      findFirst: mockConversationFindFirst,
    },
  },
}));

import { notifyCustomerBooking } from "@/lib/delivery/notify-customer-booking";

const BASE = {
  tenantId: "tenant-1",
  phoneE164: "+14045550100",
  body: "Good news, Joe confirmed your Lawn Care.",
  idempotencyKey: "booking-accept:booking-1",
  kind: "booking_confirmed" as const,
  bookingId: "booking-1",
};

const GROUP_TARGET = {
  chatId: "grp-abc",
  conversationId: "conv-group",
  isGroup: true as const,
};

beforeEach(() => {
  vi.clearAllMocks();
  delete process.env.EVAL_MODE;

  mockFindIdempotent.mockResolvedValue(null);
  mockResolveTarget.mockResolvedValue(GROUP_TARGET);
  mockSendText.mockResolvedValue({ ok: true, messageSid: "SM-booking-1" });
  mockActorUpsert.mockResolvedValue({ id: "cust-actor" });
  mockMessageCreate.mockResolvedValue({ id: "msg-1" });
  mockTransportLedgerCreate.mockResolvedValue({});
  mockConversationEventCreate.mockResolvedValue({});
  mockRecordIdempotent.mockResolvedValue(undefined);
  mockConversationUpdate.mockResolvedValue({});
  mockDeliverCustomerSms.mockResolvedValue({
    ok: true,
    channel: "sms",
    messageId: "msg-1to1",
  });
  mockConversationFindFirst.mockResolvedValue(null);
  mockLoadAndResolveSend.mockResolvedValue({
    outcome: "send",
    reason: "allowed",
    channels: ["text"],
    sendAt: new Date(),
  });
  mockEnqueueDeferredSms.mockResolvedValue({ queueItemId: "q-1" });
});

afterEach(() => {
  delete process.env.EVAL_MODE;
});

describe("notifyCustomerBooking", () => {
  it("sends via the group, writes Message + ledger + event, records idempotency", async () => {
    const result = await notifyCustomerBooking(BASE);

    expect(result).toEqual({ ok: true, isGroup: true, messageId: "msg-1" });
    expect(mockResolveTarget).toHaveBeenCalledWith(
      expect.objectContaining({
        tenantId: "tenant-1",
        customerPhoneE164: "+14045550100",
        eventKind: "status",
      }),
    );
    expect(mockSendText).toHaveBeenCalledWith(GROUP_TARGET, BASE.body, {
      idempotencyKey: BASE.idempotencyKey,
    });
    expect(mockDeliverCustomerSms).not.toHaveBeenCalled();
    expect(mockMessageCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          conversationId: "conv-group",
          channel: "sms",
          direction: "outbound",
          body: BASE.body,
          blooioMessageSid: "SM-booking-1",
        }),
      }),
    );
    expect(mockTransportLedgerCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          tenantId: "tenant-1",
          messageId: "msg-1",
          externalId: "SM-booking-1",
        }),
      }),
    );
    expect(mockConversationEventCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          tenantId: "tenant-1",
          conversationId: "conv-group",
          customerActorId: "cust-actor",
          kind: "status_change",
          summary: "Booking confirmation sent to customer",
          metadata: expect.objectContaining({
            source: "booking_notify",
            noticeKind: "booking_confirmed",
            bookingId: "booking-1",
          }),
        }),
      }),
    );
    expect(mockRecordIdempotent).toHaveBeenCalledWith(
      expect.objectContaining({
        tenantId: "tenant-1",
        conversationId: "conv-group",
        idempotencyKey: BASE.idempotencyKey,
        messageId: "msg-1",
      }),
    );
  });

  it("sends a non-group (1:1) target through the gateway's SMS transport", async () => {
    mockResolveTarget.mockResolvedValueOnce({
      chatId: "+14045550100",
      conversationId: "conv-1to1",
      isGroup: false,
    });

    const result = await notifyCustomerBooking(BASE);

    expect(result).toEqual({ ok: true, isGroup: false, messageId: "msg-1to1" });
    // Admitted by the gateway, then straight to the 1:1 transport.
    expect(mockSmsTransport).toHaveBeenCalledWith(
      expect.objectContaining({
        tenantId: "tenant-1",
        recipient: "+14045550100",
        body: BASE.body,
        messageType: "bookingResponses",
        bookingId: "booking-1",
        sms: { idempotencyKey: BASE.idempotencyKey },
      }),
    );
    expect(mockSendText).not.toHaveBeenCalled();
    expect(mockMessageCreate).not.toHaveBeenCalled();
  });

  it("still delivers customer copy when dual-role forces a 1:1 (same number)", async () => {
    // resolveCustomerCoordinationSmsTarget returns isGroup:false when the
    // customer phone equals the provider phone. That must NOT suppress the
    // booking acknowledgement / confirmation text.
    mockResolveTarget.mockResolvedValueOnce({
      chatId: "+14045550100",
      conversationId: null,
      isGroup: false,
      fromPhoneE164: "+14041000005",
    });

    const result = await notifyCustomerBooking({
      ...BASE,
      body: "We got your request for Landscaping. Joe will confirm shortly.",
      idempotencyKey: "leads-hold-ack:booking-dual",
      kind: "booking_requested",
    });

    expect(result).toEqual({ ok: true, isGroup: false, messageId: "msg-1to1" });
    expect(mockSmsTransport).toHaveBeenCalledWith(
      expect.objectContaining({
        recipient: "+14045550100",
        body: "We got your request for Landscaping. Joe will confirm shortly.",
        messageType: "requestAcknowledgments",
        sms: { idempotencyKey: "leads-hold-ack:booking-dual" },
      }),
    );
    expect(mockSendText).not.toHaveBeenCalled();
  });

  it("returns sms_suppressed when the group send is blocked by the adapter", async () => {
    mockSendText.mockResolvedValueOnce({
      ok: false,
      messageSid: "",
      error: "sms_suppressed: group_silenced",
    });

    const result = await notifyCustomerBooking(BASE);

    expect(result).toEqual({ ok: false, reason: "sms_suppressed" });
    expect(mockResolveTarget).toHaveBeenCalled();
    expect(mockSendText).toHaveBeenCalled();
    expect(mockMessageCreate).not.toHaveBeenCalled();
  });

  it("returns early when a prior dispatch exists for the idempotency key", async () => {
    mockFindIdempotent.mockResolvedValueOnce({ messageId: "msg-cached" });

    const result = await notifyCustomerBooking(BASE);

    expect(result).toEqual({ ok: true, isGroup: false, messageId: "msg-cached" });
    expect(mockResolveTarget).not.toHaveBeenCalled();
    expect(mockSendText).not.toHaveBeenCalled();
  });

  it("returns invalid_phone for an unnormalizable number", async () => {
    const result = await notifyCustomerBooking({
      ...BASE,
      phoneE164: "not-a-phone!!",
    });

    expect(result).toEqual({ ok: false, reason: "invalid_phone" });
    expect(mockFindIdempotent).not.toHaveBeenCalled();
    expect(mockSendText).not.toHaveBeenCalled();
  });

  it("reports success without a Message write when the group has no conversationId", async () => {
    mockResolveTarget.mockResolvedValueOnce({
      chatId: "grp-orphan",
      conversationId: null,
      isGroup: true,
    });
    mockConversationFindFirst.mockResolvedValueOnce(null);

    const result = await notifyCustomerBooking(BASE);

    expect(result).toEqual({ ok: true, isGroup: true, messageId: null });
    expect(mockSendText).toHaveBeenCalled();
    expect(mockMessageCreate).not.toHaveBeenCalled();
    expect(mockRecordIdempotent).not.toHaveBeenCalled();
  });

  it("records idempotency on an anchor conversation for orphan group sends", async () => {
    mockResolveTarget.mockResolvedValueOnce({
      chatId: "grp-orphan",
      conversationId: null,
      isGroup: true,
    });
    mockConversationFindFirst.mockResolvedValueOnce({ id: "conv-anchor" });

    const result = await notifyCustomerBooking(BASE);

    expect(result).toEqual({ ok: true, isGroup: true, messageId: null });
    expect(mockRecordIdempotent).toHaveBeenCalledWith(
      expect.objectContaining({
        tenantId: "tenant-1",
        conversationId: "conv-anchor",
        idempotencyKey: BASE.idempotencyKey,
        channel: "sms",
      }),
    );
  });

  it("does not treat request-received and confirmation as the same idempotency key", async () => {
    mockFindIdempotent.mockResolvedValueOnce(null);
    mockResolveTarget.mockResolvedValueOnce(GROUP_TARGET);

    await notifyCustomerBooking({
      ...BASE,
      kind: "booking_requested",
      idempotencyKey: "leads-hold-ack:booking-1",
      body: "We got your request. Joe will confirm shortly.",
    });

    expect(mockFindIdempotent).toHaveBeenCalledWith("tenant-1", "leads-hold-ack:booking-1");
    expect(mockRecordIdempotent).toHaveBeenCalledWith(
      expect.objectContaining({ idempotencyKey: "leads-hold-ack:booking-1" }),
    );

    mockFindIdempotent.mockResolvedValueOnce(null);
    mockResolveTarget.mockResolvedValueOnce(GROUP_TARGET);
    mockSendText.mockResolvedValueOnce({ ok: true, messageSid: "SM-confirm" });
    mockMessageCreate.mockResolvedValueOnce({ id: "msg-confirm" });

    await notifyCustomerBooking({
      ...BASE,
      kind: "booking_confirmed",
      idempotencyKey: "booking-accept:booking-1",
      body: "Good news, Joe confirmed your Landscaping.",
    });

    expect(mockFindIdempotent).toHaveBeenCalledWith("tenant-1", "booking-accept:booking-1");
    expect(mockSendText).toHaveBeenCalledTimes(2);
  });

  it("blocks and does not send when resolveSend blocks", async () => {
    mockLoadAndResolveSend.mockResolvedValueOnce({
      outcome: "block",
      reason: "suppressed",
      channels: [],
    });

    const result = await notifyCustomerBooking(BASE);

    expect(result).toEqual({ ok: false, reason: "suppressed" });
    expect(mockSendText).not.toHaveBeenCalled();
    expect(mockDeliverCustomerSms).not.toHaveBeenCalled();
  });

  it("lets the gateway hold it during quiet hours instead of sending now", async () => {
    const sendAt = new Date(Date.now() + 60 * 60 * 1000);
    mockLoadAndResolveSend.mockResolvedValueOnce({
      outcome: "defer",
      reason: "quiet_hours_deferred",
      channels: ["text"],
      sendAt,
    });

    const result = await notifyCustomerBooking(BASE);

    // The gateway holds it for the setting's time and delivers it then
    // (instantly in this test's passthrough), never on the group thread now.
    expect(result).toMatchObject({ ok: true, isGroup: false });
    expect(mockSendText).not.toHaveBeenCalled();
    expect(mockSmsTransport).toHaveBeenCalledWith(
      expect.objectContaining({ messageType: "bookingResponses", recipient: "+14045550100" }),
    );
  });
});
