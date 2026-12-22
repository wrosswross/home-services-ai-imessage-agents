// firstReplyMode in the instant quote text-back: direct vs group, the direct
// fallback, idempotency, and the late quiz pick as a move-to-group trigger.
import { beforeEach, describe, expect, it, vi } from "vitest";

const mockDeliverCustomerSms = vi.hoisted(() => vi.fn());
const mockFindIdempotentDispatch = vi.hoisted(() => vi.fn());
const mockGetProviderSnapshot = vi.hoisted(() => vi.fn());
const mockFindNextOpenTimes = vi.hoisted(() => vi.fn());
const mockEventCreate = vi.hoisted(() => vi.fn());
const mockFindRecordedTimePick = vi.hoisted(() => vi.fn());
const mockLoadFirstReplyMode = vi.hoisted(() => vi.fn());
const mockEnsureDirect = vi.hoisted(() => vi.fn());
const mockFindDirect = vi.hoisted(() => vi.fn());
const mockMove = vi.hoisted(() => vi.fn());

vi.mock("@/lib/prisma", () => ({ prisma: { conversationEvent: { create: mockEventCreate } } }));
vi.mock("@/lib/delivery/deliver-customer-sms", () => ({ deliverCustomerSms: mockDeliverCustomerSms }));
vi.mock("@/lib/delivery/dispatch-idempotency", () => ({
  findIdempotentDispatch: mockFindIdempotentDispatch,
}));
vi.mock("@/lib/provider/provider-data", () => ({ getProviderSnapshot: mockGetProviderSnapshot }));
vi.mock("@/lib/scheduling/next-open-times", () => ({ findNextOpenTimes: mockFindNextOpenTimes }));
vi.mock("@/lib/instant-quote/time-pick", () => ({ findRecordedTimePick: mockFindRecordedTimePick }));
vi.mock("@/lib/settings/first-reply-mode", () => ({ loadFirstReplyMode: mockLoadFirstReplyMode }));
vi.mock("@/lib/delivery/direct-customer-thread", () => ({
  ensureDirectCustomerThread: mockEnsureDirect,
  findDirectThreadForCustomer: mockFindDirect,
}));
vi.mock("@/lib/delivery/move-direct-chat-to-group", () => ({ moveDirectChatToGroup: mockMove }));

import {
  sendInstantQuoteHoldFollowUp,
  sendInstantQuoteReply,
  type InstantQuoteReplyInput,
} from "@/lib/instant-quote/send-reply";

const TENANT_ID = "5a3e0000-0000-4000-8000-000000000003";
const LEAD_ID = "5a3e0000-0000-4000-8000-000000000005";
const DIRECT_CONV = "44444444-4444-4444-8444-444444444444";

const INPUT: InstantQuoteReplyInput = {
  tenantId: TENANT_ID,
  conversationId: "33333333-3333-4333-8333-333333333333",
  customerActorId: "22222222-2222-4222-8222-222222222222",
  customerName: "Sarah",
  customerPhoneE164: "+14045550123",
  estimate: "$450 to $585",
  services: ["house wash"],
  leadId: LEAD_ID,
  idempotencyKey: `instant-quote:${LEAD_ID}`,
};

const MARKER = {
  tenantId: TENANT_ID,
  leadId: LEAD_ID,
  customerActorId: INPUT.customerActorId,
  customerPhoneE164: INPUT.customerPhoneE164,
  startedAt: "2026-11-11T12:00:00.000Z",
};

beforeEach(() => {
  vi.clearAllMocks();
  mockFindIdempotentDispatch.mockResolvedValue(null);
  mockGetProviderSnapshot.mockResolvedValue({
    businessName: "Clearwater Pro Wash",
    ownerFirstName: "Reed",
    state: "GA",
  });
  mockFindNextOpenTimes.mockResolvedValue([
    { startIso: "2026-11-13T14:00:00.000Z", label: "Thu 9am" },
    { startIso: "2026-11-14T19:00:00.000Z", label: "Fri 2pm" },
  ]);
  mockDeliverCustomerSms.mockResolvedValue({ ok: true, channel: "sms", messageId: "msg-out" });
  mockEventCreate.mockResolvedValue({});
  mockFindRecordedTimePick.mockResolvedValue(null);
  mockEnsureDirect.mockResolvedValue({ ok: true, conversationId: DIRECT_CONV, fromPhoneE164: "+14041000005" });
  mockFindDirect.mockResolvedValue(null);
});

describe("sendInstantQuoteReply, direct mode", () => {
  beforeEach(() => mockLoadFirstReplyMode.mockResolvedValue("direct"));

  it("sends one 1:1 text in the business's voice on the canonical DM thread", async () => {
    const result = await sendInstantQuoteReply(INPUT);

    expect(result).toMatchObject({ ok: true, messageId: "msg-out", duplicate: false });
    expect(mockEnsureDirect).toHaveBeenCalledWith({
      tenantId: TENANT_ID,
      customerActorId: INPUT.customerActorId,
      customerPhoneE164: INPUT.customerPhoneE164,
      leadId: LEAD_ID,
    });
    expect(mockDeliverCustomerSms).toHaveBeenCalledTimes(1);
    expect(mockDeliverCustomerSms).toHaveBeenCalledWith({
      tenantId: TENANT_ID,
      phoneE164: INPUT.customerPhoneE164,
      body: "Hi Sarah, it's Clearwater Pro Wash (Reed's assistant). Your house wash runs $450 to $585. Reed has Thu 9am or Fri 2pm open. Want one?",
      idempotencyKey: INPUT.idempotencyKey,
      messageType: "requestAcknowledgments",
      leadActor: "vinny",
      eventKind: "status",
      directConversationId: DIRECT_CONV,
    });
  });

  it("mirrors the direct send on the spine", async () => {
    await sendInstantQuoteReply(INPUT);
    expect(mockEventCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        kind: "quote_sent",
        summary: expect.stringContaining("one direct one-on-one text from the business"),
        metadata: expect.objectContaining({ firstReplyMode: "direct", directConversationId: DIRECT_CONV }),
      }),
    });
  });

  it("keeps the held-time wording when the quiz pick came first", async () => {
    await sendInstantQuoteReply(INPUT, {
      preferredTime: { scheduledAt: "2026-11-11T14:00:00.000Z", label: "Tuesday at 9 AM" },
    });
    const { body } = mockDeliverCustomerSms.mock.calls[0]![0] as { body: string };
    expect(body).toBe(
      "Hi Sarah, it's Clearwater Pro Wash (Reed's assistant). Your house wash runs $450 to $585. " +
        "You picked Tuesday at 9 AM online, so that time is set aside for you. " +
        "I'll text you once it's confirmed. The exact price gets set when we see the job.",
    );
    expect(mockFindNextOpenTimes).not.toHaveBeenCalled();
  });

  it("falls back to today's group path when the direct thread is not safe", async () => {
    mockEnsureDirect.mockResolvedValue({ ok: false, reason: "thread_linked_to_other_provider" });
    await sendInstantQuoteReply(INPUT);
    const call = mockDeliverCustomerSms.mock.calls[0]![0] as Record<string, unknown>;
    expect(call).not.toHaveProperty("directConversationId");
    expect(call.body).toMatch(/^Hi Sarah, it's Clearwater Pro Wash\. We got your quote request/);
  });

  it("is idempotent per lead: a retry sends nothing and opens no thread", async () => {
    mockFindIdempotentDispatch.mockResolvedValue({ channel: "sms", messageId: "msg-prior" });
    const result = await sendInstantQuoteReply(INPUT);
    expect(result).toMatchObject({ ok: true, messageId: "msg-prior", duplicate: true });
    expect(mockEnsureDirect).not.toHaveBeenCalled();
    expect(mockDeliverCustomerSms).not.toHaveBeenCalled();
  });
});

describe("sendInstantQuoteReply, group mode", () => {
  beforeEach(() => mockLoadFirstReplyMode.mockResolvedValue("group"));

  it("is today's group-first send, untouched", async () => {
    await sendInstantQuoteReply(INPUT);
    expect(mockEnsureDirect).not.toHaveBeenCalled();
    expect(mockDeliverCustomerSms).toHaveBeenCalledWith({
      tenantId: TENANT_ID,
      phoneE164: INPUT.customerPhoneE164,
      body:
        "Hi Sarah, it's Clearwater Pro Wash. We got your quote request for house wash. Your estimate is $450 to $585. " +
        "We'll confirm the exact price when we see the job. " +
        "I have Thu 9am or Fri 2pm open. Would either of those work for your schedule?",
      idempotencyKey: INPUT.idempotencyKey,
      messageType: "requestAcknowledgments",
      leadActor: "vinny",
      eventKind: "status",
    });
    expect(mockEventCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({ metadata: expect.objectContaining({ firstReplyMode: "group" }) }),
    });
  });
});

describe("sendInstantQuoteHoldFollowUp after a direct first reply (late quiz pick)", () => {
  const PICK = { scheduledAt: "2026-11-13T14:00:00.000Z", label: "Thu 9am", via: "form" as const };

  it("moves the chat into a group instead of sending the follow-up", async () => {
    mockFindDirect.mockResolvedValue({ conversationId: DIRECT_CONV, marker: MARKER });
    mockMove.mockResolvedValue({ status: "moved", groupConversationId: "g1", line: "x", ownerName: "Reed" });

    const result = await sendInstantQuoteHoldFollowUp(INPUT, PICK);

    expect(mockMove).toHaveBeenCalledWith({
      conversationId: DIRECT_CONV,
      trigger: "time_picked",
      timeLabel: "Thu 9am",
    });
    expect(mockDeliverCustomerSms).not.toHaveBeenCalled();
    expect(result).toEqual({ ok: true, messageId: `move-to-group:${DIRECT_CONV}`, duplicate: false });
  });

  it("stays one-on-one with the follow-up when the group cannot be made", async () => {
    mockFindDirect.mockResolvedValue({ conversationId: DIRECT_CONV, marker: MARKER });
    mockMove.mockResolvedValue({ status: "group_unavailable", reason: "group_create_failed", ownerName: "Reed" });

    await sendInstantQuoteHoldFollowUp(INPUT, PICK);

    expect(mockDeliverCustomerSms).toHaveBeenCalledWith(
      expect.objectContaining({
        idempotencyKey: `instant-quote-hold:${LEAD_ID}`,
        directConversationId: DIRECT_CONV,
      }),
    );
  });

  it("a retry after the time move sends nothing", async () => {
    mockFindDirect.mockResolvedValue({
      conversationId: DIRECT_CONV,
      marker: { ...MARKER, movedToGroupAt: "2026-11-11T13:00:00.000Z", movedBy: "time_picked" },
    });
    const result = await sendInstantQuoteHoldFollowUp(INPUT, PICK);
    expect(result).toMatchObject({ ok: true, duplicate: true });
    expect(mockMove).not.toHaveBeenCalled();
    expect(mockDeliverCustomerSms).not.toHaveBeenCalled();
  });

  it("group-mode leads keep today's follow-up", async () => {
    mockFindDirect.mockResolvedValue(null);
    await sendInstantQuoteHoldFollowUp(INPUT, PICK);
    expect(mockMove).not.toHaveBeenCalled();
    const call = mockDeliverCustomerSms.mock.calls[0]![0] as Record<string, unknown>;
    expect(call).not.toHaveProperty("directConversationId");
  });
});
