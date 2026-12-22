import { describe, it, expect, vi, beforeEach } from "vitest";

const mockFindMany = vi.hoisted(() => vi.fn());
const mockUpdate = vi.hoisted(() => vi.fn());
const mockSendOutboundEmail = vi.hoisted(() => vi.fn());
const mockDeliverCustomerSms = vi.hoisted(() => vi.fn());
const mockResolveTarget = vi.hoisted(() => vi.fn());
const mockIsWithinHours = vi.hoisted(() => vi.fn());
const mockNextWindow = vi.hoisted(() => vi.fn());
const mockReserveCustomer = vi.hoisted(() => vi.fn());
const mockActorUpsert = vi.hoisted(() => vi.fn());
const mockParticipantFindFirst = vi.hoisted(() => vi.fn());
const mockDeliveryUpdateMany = vi.hoisted(() => vi.fn());
const mockDeliveryFindUnique = vi.hoisted(() => vi.fn());
const mockPreferencesFindUnique = vi.hoisted(() => vi.fn());
const mockCommunicationEnabled = vi.hoisted(() => vi.fn());
const mockReleaseReviewAsk = vi.hoisted(() => vi.fn());

vi.mock("@/lib/prisma", () => ({
  prisma: {
    outboundQueueItem: {
      findMany: mockFindMany,
      update: mockUpdate,
    },
    actor: { upsert: mockActorUpsert },
    conversationParticipant: { findFirst: mockParticipantFindFirst },
    bookingCommunicationDelivery: {
      updateMany: mockDeliveryUpdateMany,
      findUnique: mockDeliveryFindUnique,
    },
    providerPreferences: { findUnique: mockPreferencesFindUnique },
  },
}));
vi.mock("@/lib/provider/customer-communication-overrides", () => ({
  isCustomerCommunicationEnabledForBooking: mockCommunicationEnabled,
}));

vi.mock("@/lib/provider/release-queued-review-ask", () => ({
  releaseQueuedReviewAsk: mockReleaseReviewAsk,
}));

vi.mock("@/lib/channels/agentmail/outbound", () => ({
  sendOutboundEmail: mockSendOutboundEmail,
}));

vi.mock("@/lib/delivery/deliver-customer-sms", () => ({
  deliverCustomerSms: mockDeliverCustomerSms,
}));

vi.mock("@/lib/delivery/customer-provider-group", () => ({
  resolveCustomerCoordinationSmsTarget: mockResolveTarget,
}));

vi.mock("@/lib/delivery/proactive-sms-budget", () => ({
  CUSTOMER_TRANSACTIONAL_TRIGGERS: new Set(["reminder", "review_request"]),
  isWithinProactiveSendHours: mockIsWithinHours,
  nextProactiveSendWindowStart: mockNextWindow,
  reserveCustomerProactiveSms: mockReserveCustomer,
}));

vi.mock("@/lib/logger", () => ({
  logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() },
}));

vi.mock("@/inngest/client", () => ({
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
  },
}));

import { runProcessOutboundQueue } from "@/inngest/functions/process-outbound-queue";
import { encodeSmsQueueMeta } from "@/lib/messaging/gate-customer-send";

function makeStep() {
  return {
    run: vi.fn(async (_name: string, fn: () => unknown) => fn()),
  };
}

function runQueue(now?: Date) {
  return runProcessOutboundQueue({ now, step: makeStep() });
}

beforeEach(() => {
  vi.clearAllMocks();
  mockUpdate.mockResolvedValue({});
  mockIsWithinHours.mockResolvedValue(true);
  mockNextWindow.mockResolvedValue(new Date("2026-08-12T09:00:00.000Z"));
  mockReserveCustomer.mockResolvedValue(true);
  mockActorUpsert.mockResolvedValue({ id: "actor-1" });
  mockResolveTarget.mockResolvedValue({ conversationId: "group-1" });
  mockParticipantFindFirst.mockResolvedValue(null);
  mockDeliveryUpdateMany.mockResolvedValue({ count: 1 });
  mockDeliveryFindUnique.mockResolvedValue(null);
  mockPreferencesFindUnique.mockResolvedValue(null);
  mockCommunicationEnabled.mockResolvedValue(true);
});

describe("processOutboundQueue SMS leg", () => {
  it("sends approved SMS via deliverCustomerSms (group-first path)", async () => {
    mockFindMany.mockResolvedValue([
      {
        id: "item-sms-1",
        tenantId: "tenant-1",
        body: "Confirming your visit tomorrow.",
        bodyHtml: null,
        subject: null,
        toEmail: null,
        toName: "Karen",
        toPhone: "+15551234567",
        channel: "sms",
        trigger: "reminder",
        conversationId: null,
        requestedBy: null,
        approvedBy: null,
      },
    ]);
    mockDeliverCustomerSms.mockResolvedValue({
      ok: true,
      channel: "sms",
      messageId: "msg-1",
    });

    const now = new Date("2026-08-11T15:00:00.000Z");
    const result = await runQueue(now);

    expect(result).toEqual({ processed: 1, sent: 1, failed: 0 });
    expect(mockDeliverCustomerSms).toHaveBeenCalledWith({
      tenantId: "tenant-1",
      phoneE164: "+15551234567",
      body: "Confirming your visit tomorrow.",
      idempotencyKey: "outbound-queue:item-sms-1",
      messageType: "appointmentConfirmations24h",
      customerId: undefined,
      bookingId: undefined,
      existingQueueItemId: "item-sms-1",
    });
    expect(mockSendOutboundEmail).not.toHaveBeenCalled();
    expect(mockUpdate).toHaveBeenCalledWith({
      where: { id: "item-sms-1" },
      data: { status: "sent", sentAt: now },
    });
    expect(mockDeliveryUpdateMany).toHaveBeenCalledWith({
      where: { queueItemId: "item-sms-1" },
      data: {
        status: "accepted",
        messageId: "msg-1",
        acceptedAt: now,
      },
    });
  });

  it("defers SMS when deliverCustomerSms reports a quiet-hours queue", async () => {
    mockFindMany.mockResolvedValue([
      {
        id: "item-sms-2",
        tenantId: "tenant-1",
        body: "Confirming your visit tomorrow.",
        bodyHtml: null,
        subject: null,
        toEmail: null,
        toName: null,
        toPhone: "+15551234567",
        channel: "sms",
        trigger: "reminder",
        conversationId: null,
        requestedBy: null,
        approvedBy: null,
      },
    ]);
    mockDeliverCustomerSms.mockResolvedValue({
      ok: true,
      channel: "sms",
      messageId: "q-2",
      queued: true,
    });

    const now = new Date("2026-08-11T03:00:00.000Z");
    const result = await runQueue(now);

    expect(result).toEqual({ processed: 1, sent: 0, failed: 0 });
    expect(mockDeliverCustomerSms).toHaveBeenCalled();
    expect(mockUpdate).not.toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: "sent" }),
      }),
    );
  });

  it("defers SMS on budget exhaustion using the injected now", async () => {
    mockReserveCustomer.mockResolvedValue(false);
    mockNextWindow.mockResolvedValue(new Date("2026-08-11T16:00:00.000Z"));
    mockFindMany.mockResolvedValue([
      {
        id: "item-sms-budget",
        tenantId: "tenant-1",
        body: "Confirming your visit tomorrow.",
        bodyHtml: null,
        subject: null,
        toEmail: null,
        toName: null,
        toPhone: "+15551234567",
        channel: "sms",
        trigger: "reminder",
        conversationId: null,
        requestedBy: null,
        approvedBy: null,
      },
    ]);
    const now = new Date("2026-08-11T15:00:00.000Z");

    const result = await runQueue(now);

    expect(result).toEqual({ processed: 1, sent: 0, failed: 0 });
    expect(mockReserveCustomer).toHaveBeenCalledWith(
      expect.objectContaining({ now }),
    );
    expect(mockDeliverCustomerSms).not.toHaveBeenCalled();
    expect(mockUpdate).toHaveBeenCalledWith({
      where: { id: "item-sms-budget" },
      data: {
        scheduledFor: new Date(now.getTime() + 12 * 60 * 60 * 1000),
      },
    });
  });

  it("cancels when customer is suppressed", async () => {
    mockFindMany.mockResolvedValue([
      {
        id: "item-sms-3",
        tenantId: "tenant-1",
        body: "Confirming your visit tomorrow.",
        bodyHtml: null,
        subject: null,
        toEmail: null,
        toName: null,
        toPhone: "+15551234567",
        channel: "sms",
        trigger: "reminder",
        conversationId: null,
        requestedBy: null,
        approvedBy: null,
      },
    ]);
    mockDeliverCustomerSms.mockResolvedValue({
      ok: false,
      reason: "sms_suppressed",
    });

    const result = await runQueue();

    expect(result).toEqual({ processed: 1, sent: 0, failed: 1 });
    expect(mockUpdate).toHaveBeenCalledWith({
      where: { id: "item-sms-3" },
      data: { status: "cancelled" },
    });
    expect(mockDeliveryUpdateMany).toHaveBeenCalledWith({
      where: { queueItemId: "item-sms-3" },
      data: {
        status: "skipped",
        reason: "The customer has opted out of text messages.",
      },
    });
  });

  it("skips a queued booking message disabled before send time", async () => {
    mockDeliveryFindUnique.mockResolvedValueOnce({
      tenantId: "tenant-1",
      bookingId: "booking-1",
      controlId: "appointmentConfirmations24h",
    });
    mockCommunicationEnabled.mockResolvedValueOnce(false);
    mockFindMany.mockResolvedValue([
      {
        id: "item-sms-4",
        tenantId: "tenant-1",
        body: "Confirming your visit tomorrow.",
        bodyHtml: null,
        subject: null,
        toEmail: null,
        toName: null,
        toPhone: "+15551234567",
        channel: "sms",
        trigger: "reminder",
        conversationId: null,
        requestedBy: null,
        approvedBy: null,
      },
    ]);

    const result = await runQueue();

    expect(result).toEqual({ processed: 1, sent: 0, failed: 0 });
    expect(mockDeliverCustomerSms).not.toHaveBeenCalled();
    expect(mockDeliveryUpdateMany).toHaveBeenCalledWith({
      where: { queueItemId: "item-sms-4" },
      data: {
        status: "skipped",
        reason: "Disabled before the scheduled send.",
      },
    });
  });
});

describe("processOutboundQueue releases a deferred review ask it cancels", () => {
  const reviewItem = () => ({
    id: "item-review-1",
    tenantId: "tenant-1",
    body: "Thanks again for having us. https://village.example.com/reviews/T",
    bodyHtml: encodeSmsQueueMeta({
      v: 1,
      messageType: "reviewRequests",
      customerId: null,
      bookingId: "booking-1",
      reviewRequestId: "rr-1",
    }),
    subject: null,
    toEmail: null,
    toName: "Karen",
    toPhone: "+15551234567",
    channel: "sms",
    trigger: "review_request",
    conversationId: null,
    requestedBy: null,
    approvedBy: null,
  });

  it("keeps the link on a re-deliver", async () => {
    mockFindMany.mockResolvedValue([reviewItem()]);
    mockDeliverCustomerSms.mockResolvedValue({ ok: true, channel: "sms", messageId: "m1" });
    await runQueue();
    expect(mockDeliverCustomerSms).toHaveBeenCalledWith(
      expect.objectContaining({ reviewRequestId: "rr-1", existingQueueItemId: "item-review-1" }),
    );
    expect(mockReleaseReviewAsk).not.toHaveBeenCalled();
  });

  it.each([
    [{ ok: false, reason: "sms_suppressed" }, "sms_suppressed"],
    [{ ok: false, reason: "message_off" }, "message_off"],
    [{ ok: false, reason: "messaging_off" }, "messaging_off"],
  ])("releases on %j", async (deliver, reason) => {
    mockFindMany.mockResolvedValue([reviewItem()]);
    mockDeliverCustomerSms.mockResolvedValue(deliver);
    await runQueue();
    expect(mockUpdate).toHaveBeenCalledWith({
      where: { id: "item-review-1" },
      data: { status: "cancelled" },
    });
    expect(mockReleaseReviewAsk).toHaveBeenCalledWith(
      expect.objectContaining({ id: "item-review-1", tenantId: "tenant-1" }),
      reason,
    );
  });
});
