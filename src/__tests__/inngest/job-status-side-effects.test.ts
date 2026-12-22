import { beforeEach, describe, expect, it, vi } from "vitest";

const mockDeliverCustomerSms = vi.hoisted(() => vi.fn());
const mockCommunicationEnabled = vi.hoisted(() => vi.fn());
const mockPreferencesFindUnique = vi.hoisted(() => vi.fn());
const mockGetProviderSnapshot = vi.hoisted(() => vi.fn());
const mockSendBookingInvite = vi.hoisted(() => vi.fn());
const mockSendBookingCancel = vi.hoisted(() => vi.fn());
const mockInngestSend = vi.hoisted(() => vi.fn());

vi.mock("@/lib/delivery/deliver-customer-sms", () => ({
  deliverCustomerSms: mockDeliverCustomerSms,
}));

vi.mock("@/lib/provider/customer-communication-overrides", () => ({
  resolveCustomerCommunicationForBooking: mockCommunicationEnabled,
}));

vi.mock("@/lib/provider/provider-data", () => ({
  getProviderSnapshot: mockGetProviderSnapshot,
}));

vi.mock("@/lib/calendar/job-calendar", () => ({
  sendBookingInvite: mockSendBookingInvite,
  sendBookingCancel: mockSendBookingCancel,
}));

vi.mock("@/lib/channels/agentmail/outbound", () => ({
  sendOutboundEmail: vi.fn().mockResolvedValue({ status: "sent" }),
}));

vi.mock("@/lib/documents/render-pdf", () => ({
  renderInvoicePdfByToken: vi.fn().mockResolvedValue(null),
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    providerPreferences: { findUnique: mockPreferencesFindUnique },
    $queryRaw: vi.fn().mockResolvedValue([]),
  },
}));

vi.mock("@/lib/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

vi.mock("@/lib/inngest", () => ({
  inngest: {
    send: (...args: unknown[]) => mockInngestSend(...args),
    createFunction: vi.fn(
      (
        opts: { id: string },
        trigger: unknown,
        handler: (args: unknown) => unknown,
      ) =>
        Object.assign((args: unknown) => handler(args), {
          opts,
          trigger,
          fn: handler,
        }),
    ),
  },
}));

import {
  notifyCustomerOfJobStatus,
  runJobStatusSideEffects,
} from "@/inngest/functions/job-status-side-effects";

const BOOKING_ID = "aaaaaaaa-0000-0000-0000-000000000001";
const CUSTOMER_PHONE = "+14045550199";

const BASE = {
  tenantId: "tenant-1",
  bookingId: BOOKING_ID,
  conversationId: "conv-1",
  customerPhone: CUSTOMER_PHONE,
  customerFirstName: "Karen",
} as const;

beforeEach(() => {
  vi.clearAllMocks();
  mockGetProviderSnapshot.mockResolvedValue({ businessName: "Patel Plumbing" });
  mockDeliverCustomerSms.mockResolvedValue({ ok: true, channel: "sms", messageId: "msg-1" });
  mockSendBookingInvite.mockResolvedValue(undefined);
  mockSendBookingCancel.mockResolvedValue(undefined);
  mockInngestSend.mockResolvedValue(undefined);
  mockPreferencesFindUnique.mockResolvedValue({
    channelPolicy: { customerCommunication: { statusUpdates: true } },
    proactiveEnabled: true,
  });
  mockCommunicationEnabled.mockResolvedValue({ enabled: true, bodyOverride: null });
});

describe("notifyCustomerOfJobStatus", () => {
  it("on_my_way uses composeOnTheWaySms and the shared customer-status key", async () => {
    const result = await notifyCustomerOfJobStatus({
      ...BASE,
      transition: "on_my_way",
    });

    expect(result).toEqual({ sent: true });
    expect(mockDeliverCustomerSms).toHaveBeenCalledOnce();
    const call = mockDeliverCustomerSms.mock.calls[0]![0];
    expect(call.body).toBe("Patel Plumbing is on the way.");
    expect(call.eventKind).toBe("on_the_way");
    expect(call.idempotencyKey).toBe(`customer-status:${BOOKING_ID}:on_the_way`);
    expect(call.phoneE164).toBe(CUSTOMER_PHONE);
  });

  it("job_complete uses composeCompletedSms and the shared customer-status key", async () => {
    const result = await notifyCustomerOfJobStatus({
      ...BASE,
      transition: "job_complete",
    });

    expect(result).toEqual({ sent: true });
    const call = mockDeliverCustomerSms.mock.calls[0]![0];
    expect(call.body).toBe(
      "Patel Plumbing has completed the service. Let us know if you have any questions.",
    );
    expect(call.eventKind).toBe("completed");
    expect(call.idempotencyKey).toBe(`customer-status:${BOOKING_ID}:completed`);
  });

  it("skips SMS when status updates are disabled", async () => {
    mockDeliverCustomerSms.mockResolvedValueOnce({
      ok: false,
      reason: "message_off",
    });

    const result = await notifyCustomerOfJobStatus({
      ...BASE,
      transition: "on_my_way",
    });

    expect(result).toEqual({ sent: false, reason: "message_off" });
    expect(mockDeliverCustomerSms).toHaveBeenCalledWith(
      expect.objectContaining({ messageType: "statusUpdates" }),
    );
  });

  it("skips SMS when proactive messages are paused", async () => {
    mockDeliverCustomerSms.mockResolvedValueOnce({
      ok: false,
      reason: "messaging_off",
    });

    const result = await notifyCustomerOfJobStatus({
      ...BASE,
      transition: "on_my_way",
    });

    expect(result).toEqual({ sent: false, reason: "messaging_off" });
    expect(mockDeliverCustomerSms).toHaveBeenCalledOnce();
  });

  it("skips SMS when there is no customer phone", async () => {
    const result = await notifyCustomerOfJobStatus({
      ...BASE,
      customerPhone: null,
      transition: "on_my_way",
    });

    expect(result).toEqual({ sent: false, reason: "no_phone" });
    expect(mockDeliverCustomerSms).not.toHaveBeenCalled();
  });

  it("job_cancel is not a status SMS", async () => {
    const result = await notifyCustomerOfJobStatus({
      ...BASE,
      transition: "job_cancel",
    });

    expect(result).toEqual({ sent: false, reason: "not_a_status_sms" });
    expect(mockDeliverCustomerSms).not.toHaveBeenCalled();
  });
});

describe("runJobStatusSideEffects", () => {
  it("on_my_way texts the customer, sends a calendar invite, and emits booking.confirmed", async () => {
    await runJobStatusSideEffects({
      ...BASE,
      transition: "on_my_way",
    });

    expect(mockDeliverCustomerSms).toHaveBeenCalledOnce();
    expect(mockSendBookingInvite).toHaveBeenCalledWith({
      tenantId: "tenant-1",
      conversationId: "conv-1",
      bookingId: BOOKING_ID,
    });
    expect(mockInngestSend).toHaveBeenCalledWith({
      name: "comms/booking.confirmed",
      data: { bookingId: BOOKING_ID, providerProfileId: "tenant-1" },
    });
  });

  it("job_start sends a calendar invite without customer SMS or booking.confirmed", async () => {
    await runJobStatusSideEffects({
      ...BASE,
      transition: "job_start",
    });

    expect(mockDeliverCustomerSms).not.toHaveBeenCalled();
    expect(mockSendBookingInvite).toHaveBeenCalledWith({
      tenantId: "tenant-1",
      conversationId: "conv-1",
      bookingId: BOOKING_ID,
    });
    expect(mockInngestSend).not.toHaveBeenCalledWith({
      name: "comms/booking.confirmed",
      data: { bookingId: BOOKING_ID, providerProfileId: "tenant-1" },
    });
  });

  it("job_complete texts the customer and emits job.completed", async () => {
    await runJobStatusSideEffects({
      ...BASE,
      transition: "job_complete",
    });

    expect(mockDeliverCustomerSms).toHaveBeenCalledOnce();
    expect(mockInngestSend).toHaveBeenCalledWith({
      name: "comms/job.completed",
      data: { bookingId: BOOKING_ID, providerProfileId: "tenant-1" },
    });
  });

  it("job_cancel sends a calendar cancel and does not text the customer", async () => {
    await runJobStatusSideEffects({
      ...BASE,
      transition: "job_cancel",
    });

    expect(mockDeliverCustomerSms).not.toHaveBeenCalled();
    expect(mockSendBookingCancel).toHaveBeenCalledWith({
      tenantId: "tenant-1",
      conversationId: "conv-1",
      bookingId: BOOKING_ID,
    });
  });
});

describe("runJobStatusSideEffects on an imported booking", () => {
  it("sends nothing: no text, invite, email or follow-up event", async () => {
    const { prisma } = await import("@/lib/prisma");
    vi.mocked(prisma.$queryRaw).mockResolvedValueOnce([{ source: "import", import_batch_id: "batch-1" }] as never);
    await runJobStatusSideEffects({ ...BASE, transition: "job_complete" });
    expect(mockDeliverCustomerSms).not.toHaveBeenCalled();
    expect(mockSendBookingInvite).not.toHaveBeenCalled();
    expect(mockInngestSend).not.toHaveBeenCalled();
  });
});
