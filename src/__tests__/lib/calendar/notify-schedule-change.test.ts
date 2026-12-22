import { describe, it, expect, vi, beforeEach } from "vitest";

const mockNotifyProvider = vi.hoisted(() => vi.fn());
const mockConversationEventFindFirst = vi.hoisted(() => vi.fn());
const mockConversationEventCreate = vi.hoisted(() => vi.fn());
const mockConversationFindFirst = vi.hoisted(() => vi.fn());
const mockChannelEndpointFindFirst = vi.hoisted(() => vi.fn());
const mockMessageCreate = vi.hoisted(() => vi.fn());
const mockTransportLedgerCreate = vi.hoisted(() => vi.fn());
const mockBlooioSend = vi.hoisted(() => vi.fn());
const mockMergeCollectedFacts = vi.hoisted(() => vi.fn());
const mockQueryRaw = vi.hoisted(() => vi.fn());

vi.mock("@/lib/delivery/notify-provider", () => ({
  notifyProvider: mockNotifyProvider,
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    conversationEvent: {
      findFirst: mockConversationEventFindFirst,
      create: mockConversationEventCreate,
    },
    conversation: { findFirst: mockConversationFindFirst },
    channelEndpoint: { findFirst: mockChannelEndpointFindFirst },
    message: { create: mockMessageCreate },
    transportLedger: { create: mockTransportLedgerCreate },
    $queryRaw: mockQueryRaw,
  },
}));

vi.mock("@/lib/channels/blooio/adapter", () => ({
  blooioAdapter: { send: mockBlooioSend },
}));

vi.mock("@/lib/calendar/calendar-facts", () => ({
  mergeCollectedFacts: mockMergeCollectedFacts,
}));

vi.mock("@/lib/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

vi.mock("@/lib/locale/translate-provider-notify", () => ({
  translateProviderNotifyMessage: vi.fn(async (_tenantId: string, message: string) => ({
    text: message,
    language: "en" as const,
  })),
}));

import { notifyScheduleChange } from "@/lib/calendar/notify-schedule-change";

const BASE_OPTS = {
  tenantId: "tenant-1",
  kind: "reschedule" as const,
  summary: "Job moved to Thursday at 2pm",
  bookingId: "booking-1",
  customerActorId: "customer-actor-1",
  idempotencyKey: "sched-key-1",
};

beforeEach(() => {
  vi.clearAllMocks();
  delete process.env.EVAL_MODE;

  mockConversationEventFindFirst.mockResolvedValue(null);
  mockNotifyProvider.mockResolvedValue({ ok: true });
  mockConversationEventCreate.mockResolvedValue({ id: "evt-1" });
  mockChannelEndpointFindFirst.mockResolvedValue({ address: "+15550001111" });
  mockBlooioSend.mockResolvedValue({
    status: "accepted",
    messageSid: "SM-crew-1",
    error: null,
  });
  mockMessageCreate.mockResolvedValue({ id: "msg-1" });
  mockQueryRaw.mockResolvedValue([]);
});

describe("notifyScheduleChange", () => {
  it("fans out to provider and booking-scoped team_group", async () => {
    mockConversationFindFirst
      .mockResolvedValueOnce({ id: "provider-conv-1" }) // provider_dm
      .mockResolvedValueOnce({ id: "team-conv-1", blooioSid: "group:crew-group-1" }); // jobId match

    const result = await notifyScheduleChange(BASE_OPTS);

    expect(result).toEqual({ ok: true });
    expect(mockNotifyProvider).toHaveBeenCalledWith({
      tenantId: BASE_OPTS.tenantId,
      message: BASE_OPTS.summary,
      sourceConversationId: undefined,
      pendingFacts: undefined,
    });
    expect(mockConversationEventCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        tenantId: BASE_OPTS.tenantId,
        conversationId: "provider-conv-1",
        kind: "schedule_change",
        metadata: expect.objectContaining({
          idempotencyKey: BASE_OPTS.idempotencyKey,
          bookingId: BASE_OPTS.bookingId,
        }),
      }),
    });
    expect(mockBlooioSend).toHaveBeenCalledWith({
      fromPhoneE164: "+15550001111",
      toPhoneE164: "crew-group-1",
      body: `Schedule update: ${BASE_OPTS.summary}`,
    });
    // Booking-scoped team_group wins: do not fall through to assigned-crew SQL.
    expect(mockQueryRaw).not.toHaveBeenCalled();
  });

  it("returns early without fan-out when idempotency key already processed", async () => {
    mockConversationEventFindFirst.mockResolvedValueOnce({ id: "existing-evt" });

    const result = await notifyScheduleChange(BASE_OPTS);

    expect(result).toEqual({ ok: true });
    expect(mockNotifyProvider).not.toHaveBeenCalled();
    expect(mockConversationEventCreate).not.toHaveBeenCalled();
    expect(mockBlooioSend).not.toHaveBeenCalled();
  });

  it("without booking-scoped team_group SMS-notifies assigned crew (not a random team_group)", async () => {
    mockConversationFindFirst
      .mockReset()
      .mockResolvedValueOnce({ id: "provider-conv-1" }) // provider_dm
      .mockResolvedValueOnce(null) // no jobId-scoped team_group
      .mockResolvedValueOnce(null) // no facts-scoped team_group
      .mockResolvedValueOnce({ id: "crew-dm-1" }); // crew_dm for assigned phone

    mockQueryRaw.mockResolvedValueOnce([{ phone: "+15551234567" }]);

    const result = await notifyScheduleChange(BASE_OPTS);

    expect(result).toEqual({ ok: true });
    expect(mockNotifyProvider).toHaveBeenCalledOnce();
    expect(mockConversationEventCreate).toHaveBeenCalledOnce();
    expect(mockQueryRaw).toHaveBeenCalledOnce();
    expect(mockBlooioSend).toHaveBeenCalledWith({
      fromPhoneE164: "+15550001111",
      toPhoneE164: "+15551234567",
      body: `Schedule update: ${BASE_OPTS.summary}`,
    });
    expect(mockMessageCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        conversationId: "crew-dm-1",
        direction: "outbound",
        body: `Schedule update: ${BASE_OPTS.summary}`,
      }),
    });
  });

  it("without booking-scoped team_group fans out to every assigned crew phone", async () => {
    mockConversationFindFirst
      .mockReset()
      .mockResolvedValueOnce({ id: "provider-conv-1" })
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(null) // no crew_dm for first phone
      .mockResolvedValueOnce({ id: "crew-dm-2" });

    mockQueryRaw.mockResolvedValueOnce([
      { phone: "+15551110001" },
      { phone: "+15551110002" },
    ]);
    mockBlooioSend
      .mockResolvedValueOnce({ status: "accepted", messageSid: "SM-1", error: null })
      .mockResolvedValueOnce({ status: "accepted", messageSid: "SM-2", error: null });

    const result = await notifyScheduleChange(BASE_OPTS);

    expect(result).toEqual({ ok: true });
    expect(mockBlooioSend).toHaveBeenCalledTimes(2);
    expect(mockBlooioSend).toHaveBeenNthCalledWith(1, {
      fromPhoneE164: "+15550001111",
      toPhoneE164: "+15551110001",
      body: `Schedule update: ${BASE_OPTS.summary}`,
    });
    expect(mockBlooioSend).toHaveBeenNthCalledWith(2, {
      fromPhoneE164: "+15550001111",
      toPhoneE164: "+15551110002",
      body: `Schedule update: ${BASE_OPTS.summary}`,
    });
  });

  it("still succeeds when no booking-scoped team_group and no assigned crew", async () => {
    mockConversationFindFirst
      .mockReset()
      .mockResolvedValueOnce({ id: "provider-conv-1" })
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(null);
    mockQueryRaw.mockResolvedValueOnce([]);

    const result = await notifyScheduleChange(BASE_OPTS);

    expect(result).toEqual({ ok: true });
    expect(mockNotifyProvider).toHaveBeenCalledOnce();
    expect(mockConversationEventCreate).toHaveBeenCalledOnce();
    expect(mockBlooioSend).not.toHaveBeenCalled();
  });

  it("skips assigned-crew lookup when bookingId is missing", async () => {
    mockConversationFindFirst
      .mockReset()
      .mockResolvedValueOnce({ id: "provider-conv-1" })
      .mockResolvedValueOnce(null); // no tenant team_group either

    const { bookingId: _omit, ...optsWithoutBooking } = BASE_OPTS;
    const result = await notifyScheduleChange(optsWithoutBooking);

    expect(result).toEqual({ ok: true });
    expect(mockQueryRaw).not.toHaveBeenCalled();
    expect(mockBlooioSend).not.toHaveBeenCalled();
  });

  it("skipProvider still fans out to per-booking crew", async () => {
    mockConversationFindFirst
      .mockReset()
      .mockResolvedValueOnce({ id: "provider-conv-1" })
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ id: "crew-dm-1" });
    mockQueryRaw.mockResolvedValueOnce([{ phone: "+15551234567" }]);

    const result = await notifyScheduleChange({
      ...BASE_OPTS,
      skipProvider: true,
    });

    expect(result).toEqual({ ok: true });
    expect(mockNotifyProvider).not.toHaveBeenCalled();
    expect(mockQueryRaw).toHaveBeenCalledOnce();
    expect(mockBlooioSend).toHaveBeenCalledWith({
      fromPhoneE164: "+15550001111",
      toPhoneE164: "+15551234567",
      body: `Schedule update: ${BASE_OPTS.summary}`,
    });
  });
});
