import { beforeEach, describe, expect, it, vi } from "vitest";

const mockDeliverCustomerSms = vi.hoisted(() => vi.fn());
const mockFindIdempotentDispatch = vi.hoisted(() => vi.fn());
const mockGetProviderSnapshot = vi.hoisted(() => vi.fn());
const mockFindNextOpenTimes = vi.hoisted(() => vi.fn());
const mockEventCreate = vi.hoisted(() => vi.fn());
const mockFindRecordedTimePick = vi.hoisted(() => vi.fn());

vi.mock("@/lib/prisma", () => ({
  prisma: { conversationEvent: { create: mockEventCreate } },
}));
vi.mock("@/lib/delivery/deliver-customer-sms", () => ({
  deliverCustomerSms: mockDeliverCustomerSms,
}));
vi.mock("@/lib/delivery/dispatch-idempotency", () => ({
  findIdempotentDispatch: mockFindIdempotentDispatch,
}));
vi.mock("@/lib/provider/provider-data", () => ({
  getProviderSnapshot: mockGetProviderSnapshot,
}));
vi.mock("@/lib/scheduling/next-open-times", () => ({
  findNextOpenTimes: mockFindNextOpenTimes,
}));
vi.mock("@/lib/instant-quote/time-pick", () => ({
  findRecordedTimePick: mockFindRecordedTimePick,
}));

import {
  instantQuoteIdempotencyKey,
  sendInstantQuoteHoldFollowUp,
  sendInstantQuoteReply,
  type InstantQuoteReplyInput,
} from "@/lib/instant-quote/send-reply";

const TENANT_ID = "5a3e0000-0000-4000-8000-000000000003";
const LEAD_ID = "5a3e0000-0000-4000-8000-000000000005";

const INPUT: InstantQuoteReplyInput = {
  tenantId: TENANT_ID,
  conversationId: "33333333-3333-4333-8333-333333333333",
  customerActorId: "22222222-2222-4222-8222-222222222222",
  customerName: "Dana",
  customerPhoneE164: "+14045550123",
  estimate: "$450 to $585",
  leadId: LEAD_ID,
  idempotencyKey: `instant-quote:${LEAD_ID}`,
};

beforeEach(() => {
  vi.clearAllMocks();
  mockFindIdempotentDispatch.mockResolvedValue(null);
  mockGetProviderSnapshot.mockResolvedValue({
    businessName: "Peachtree Pressure Washing",
    state: "GA",
  });
  mockFindNextOpenTimes.mockResolvedValue([
    { startIso: "2026-10-26T13:00:00.000Z", label: "Monday at 9 AM" },
    { startIso: "2026-10-27T13:00:00.000Z", label: "Tuesday at 9 AM" },
  ]);
  mockDeliverCustomerSms.mockResolvedValue({ ok: true, channel: "sms", messageId: "msg-out" });
  mockEventCreate.mockResolvedValue({});
  mockFindRecordedTimePick.mockResolvedValue(null);
});

const TUE_9 = { scheduledAt: "2026-10-27T09:00:00.000Z", label: "Tuesday at 9 AM" };

describe("instantQuoteIdempotencyKey", () => {
  it("keys by lead, falling back to the inbound message", () => {
    expect(instantQuoteIdempotencyKey({ leadId: LEAD_ID, inboundMessageId: "m1" })).toBe(
      `instant-quote:${LEAD_ID}`,
    );
    expect(instantQuoteIdempotencyKey({ leadId: undefined, inboundMessageId: "m1" })).toBe(
      "instant-quote:m1",
    );
  });
});

describe("sendInstantQuoteReply", () => {
  it("texts the customer the estimate and open times as the business", async () => {
    const result = await sendInstantQuoteReply(INPUT);

    expect(result).toEqual({
      ok: true,
      messageId: "msg-out",
      duplicate: false,
      offeredTimes: ["2026-10-26T13:00:00.000Z", "2026-10-27T13:00:00.000Z"],
      heldTime: null,
    });
    expect(mockFindNextOpenTimes).toHaveBeenCalledWith(TENANT_ID, { state: "GA" });
    expect(mockDeliverCustomerSms).toHaveBeenCalledWith({
      tenantId: TENANT_ID,
      phoneE164: "+14045550123",
      body:
        "Hi Dana, it's Peachtree Pressure Washing. Your instant quote estimate is $450 to $585. " +
        "We'll confirm the exact price when we see the job. " +
        "I have Monday at 9 AM or Tuesday at 9 AM open. Would either of those work for your schedule?",
      idempotencyKey: `instant-quote:${LEAD_ID}`,
      messageType: "requestAcknowledgments",
      leadActor: "vinny",
      eventKind: "status",
    });
  });

  it("mirrors the offer on the conversation event spine", async () => {
    await sendInstantQuoteReply(INPUT);

    expect(mockEventCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        tenantId: TENANT_ID,
        conversationId: INPUT.conversationId,
        customerActorId: INPUT.customerActorId,
        kind: "quote_sent",
        summary:
          "Instant quote texted to customer: $450 to $585. Offered Monday at 9 AM or Tuesday at 9 AM.",
        metadata: expect.objectContaining({ source: "instant_quote", leadId: LEAD_ID }),
      }),
    });
  });

  it("without an estimate, says the request came in and skips the calendar", async () => {
    const { estimate: _omit, ...noPrice } = INPUT;
    const result = await sendInstantQuoteReply({ ...noPrice, services: ["lawn mowing"] });

    expect(result).toMatchObject({ ok: true, offeredTimes: [] });
    expect(mockFindNextOpenTimes).not.toHaveBeenCalled();
    expect(mockDeliverCustomerSms).toHaveBeenCalledWith(
      expect.objectContaining({
        body:
          "Hi Dana, it's Peachtree Pressure Washing. Thanks for asking about lawn mowing. " +
          "What day of the week works best for you?",
      }),
    );
    expect(mockEventCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        kind: "status_change",
        summary:
          "Texted customer that their request for lawn mowing came in and the business will text a price. Asked what day works.",
        metadata: expect.objectContaining({ source: "request_received", estimate: null }),
      }),
    });
  });

  it("still sends the estimate when the calendar lookup fails", async () => {
    mockFindNextOpenTimes.mockRejectedValue(new Error("db down"));

    const result = await sendInstantQuoteReply(INPUT);

    expect(result.ok).toBe(true);
    expect(mockDeliverCustomerSms).toHaveBeenCalledWith(
      expect.objectContaining({
        body: expect.stringContaining("What day works best for your schedule?"),
      }),
    );
  });

  it("does not text twice for the same lead", async () => {
    mockFindIdempotentDispatch.mockResolvedValue({ channel: "sms", messageId: "msg-prior" });

    const result = await sendInstantQuoteReply(INPUT);

    expect(result).toEqual({
      ok: true,
      messageId: "msg-prior",
      duplicate: true,
      offeredTimes: [],
      heldTime: null,
    });
    expect(mockDeliverCustomerSms).not.toHaveBeenCalled();
    expect(mockEventCreate).not.toHaveBeenCalled();
  });

  it("reports a soft failure (STOP) without recording an offer", async () => {
    mockDeliverCustomerSms.mockResolvedValue({ ok: false, reason: "sms_suppressed" });

    const result = await sendInstantQuoteReply(INPUT);

    expect(result).toEqual({ ok: false, reason: "sms_suppressed" });
    expect(mockEventCreate).not.toHaveBeenCalled();
  });

  it("confirms the time booked online instead of offering times", async () => {
    const result = await sendInstantQuoteReply(
      { ...INPUT, services: ["house siding", "driveway", "deck"] },
      { preferredTime: { ...TUE_9, holdId: "hold-1", via: "form" } },
    );

    expect(result).toMatchObject({ ok: true, heldTime: TUE_9.scheduledAt, offeredTimes: [] });
    expect(mockFindNextOpenTimes).not.toHaveBeenCalled();
    expect(mockDeliverCustomerSms.mock.calls[0]![0].body).toBe(
      "Hi Dana, it's Peachtree Pressure Washing. We got your quote request for house siding, driveway, and deck. " +
        "Your estimate is $450 to $585. You picked Tuesday at 9 AM online, so that time is set aside for you. " +
        "We'll text you once it's confirmed, and we'll confirm the exact price when we see the job.",
    );
    expect(mockEventCreate.mock.calls[0]![0].data).toMatchObject({
      kind: "quote_sent",
      summary:
        "Instant quote texted to customer: $450 to $585 for house siding, driveway, and deck. " +
        "Confirmed the time they picked online, Tuesday at 9 AM, as tentatively set aside (no times offered); " +
        "the business will text to confirm.",
      metadata: expect.objectContaining({ heldTime: TUE_9.scheduledAt, holdId: "hold-1", offeredTimes: [] }),
    });
  });

  it("reads a pick recorded just as the wait ended", async () => {
    mockFindRecordedTimePick.mockResolvedValue(TUE_9);

    const result = await sendInstantQuoteReply(INPUT, { preferredTime: null });

    expect(mockFindRecordedTimePick).toHaveBeenCalledWith(TENANT_ID, LEAD_ID);
    expect(result).toMatchObject({ ok: true, heldTime: TUE_9.scheduledAt });
  });
});

describe("sendInstantQuoteHoldFollowUp", () => {
  it("texts one short confirmation, keyed per lead", async () => {
    const result = await sendInstantQuoteHoldFollowUp(INPUT, TUE_9);

    expect(result).toEqual({ ok: true, messageId: "msg-out", duplicate: false });
    expect(mockDeliverCustomerSms).toHaveBeenCalledWith(
      expect.objectContaining({
        body:
          "Thanks, Dana. You picked Tuesday at 9 AM online, so that time is set aside for you and " +
          "there's no need to pick one here. We'll text you once it's confirmed.",
        idempotencyKey: `instant-quote-hold:${LEAD_ID}`,
        messageType: "requestAcknowledgments",
      leadActor: "vinny",
      }),
    );
    expect(mockEventCreate.mock.calls[0]![0].data).toMatchObject({ kind: "schedule_change" });
  });

  it("sends nothing for a hold the customer made by replying to the text", async () => {
    expect(await sendInstantQuoteHoldFollowUp(INPUT, { ...TUE_9, via: "text" })).toEqual({
      ok: false,
      reason: "held_by_text",
    });
    expect(mockDeliverCustomerSms).not.toHaveBeenCalled();
    expect(mockEventCreate).not.toHaveBeenCalled();
  });

  it("does not send twice", async () => {
    mockFindIdempotentDispatch.mockResolvedValue({ channel: "sms", messageId: "msg-prior" });
    expect(await sendInstantQuoteHoldFollowUp(INPUT, TUE_9)).toEqual({
      ok: true,
      messageId: "msg-prior",
      duplicate: true,
    });
    expect(mockDeliverCustomerSms).not.toHaveBeenCalled();
  });
});
