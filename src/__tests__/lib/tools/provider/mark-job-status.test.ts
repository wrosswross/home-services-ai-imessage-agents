// Tests for the mark_job_status tool, including customer notification
// and crew-scoped booking resolution + dispatch sync.

import { describe, it, expect, vi, beforeEach } from "vitest";

const mockTransitionBookingStatus = vi.hoisted(() => vi.fn());
const mockSyncCrewDispatchStatus = vi.hoisted(() => vi.fn());
const mockGetNextActiveBooking = vi.hoisted(() => vi.fn());
const mockGetNextActiveBookingForCustomer = vi.hoisted(() => vi.fn());
const mockLookupCustomer = vi.hoisted(() => vi.fn());
const mockGetCrewNextActiveBooking = vi.hoisted(() => vi.fn());
const mockResolvePublicCrewMemberId = vi.hoisted(() => vi.fn());
const mockGetProviderSnapshot = vi.hoisted(() => vi.fn());
const mockDeliverCustomerSms = vi.hoisted(() => vi.fn());
const mockRequireCtx = vi.hoisted(() => vi.fn());
const mockPreferencesFindUnique = vi.hoisted(() => vi.fn());
const mockCommunicationEnabled = vi.hoisted(() => vi.fn());

vi.mock("@/lib/provider/public-write", () => ({
  transitionBookingStatus: mockTransitionBookingStatus,
  syncCrewDispatchStatus: mockSyncCrewDispatchStatus,
}));

vi.mock("@/lib/provider/provider-data", () => ({
  getNextActiveBooking: mockGetNextActiveBooking,
  getNextActiveBookingForCustomer: mockGetNextActiveBookingForCustomer,
  lookupCustomer: mockLookupCustomer,
  getCrewNextActiveBooking: mockGetCrewNextActiveBooking,
  resolvePublicCrewMemberId: mockResolvePublicCrewMemberId,
  getProviderSnapshot: mockGetProviderSnapshot,
}));

vi.mock("@/lib/delivery/deliver-customer-sms", () => ({
  deliverCustomerSms: mockDeliverCustomerSms,
}));

vi.mock("@/lib/inngest", () => ({
  inngest: { send: vi.fn().mockResolvedValue(undefined) },
}));

vi.mock("@/lib/channels/agentmail/outbound", () => ({
  sendOutboundEmail: vi.fn().mockResolvedValue({ messageId: "em-1", threadId: "th-1", status: "sent" }),
}));
vi.mock("@/lib/documents/render-pdf", () => ({
  renderInvoicePdfByToken: vi.fn().mockResolvedValue({
    buffer: Buffer.from("fake-pdf"),
    data: {},
  }),
}));
vi.mock("@/lib/calendar/job-calendar", () => ({
  sendBookingInvite: vi.fn().mockResolvedValue(undefined),
  sendBookingCancel: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("@/lib/provider/customer-communication-overrides", () => ({
  resolveCustomerCommunicationForBooking: mockCommunicationEnabled,
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    actor: { findUnique: vi.fn().mockResolvedValue({ phoneE164: "+14045550100" }) },
    channelEndpoint: {
      findFirst: vi.fn().mockResolvedValue({ address: "+14041000005" }),
    },
    providerPreferences: { findUnique: mockPreferencesFindUnique },
    $queryRaw: vi.fn().mockResolvedValue([]),
  },
}));

vi.mock("@/lib/context", () => ({
  requireCtx: mockRequireCtx,
  ctxStore: {
    run: vi.fn().mockImplementation((_ctx: unknown, fn: () => unknown) => fn()),
  },
}));

vi.mock("@/lib/logger", () => ({
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn() },
}));

import type { AkTool } from "@/agents/shared/tools-adapter";
import { inngest } from "@/lib/inngest";
import { markJobStatus } from "@/lib/tools/provider/mark-job-status";
import { sendBookingInvite, sendBookingCancel } from "@/lib/calendar/job-calendar";

// Cast the tool handler to the looser AkTool signature used in the agent loop,
// so tests can pass null as the second argument without TypeScript errors.
const handler = (markJobStatus as unknown as AkTool).handler;

const BOOKING_ID = "aaaaaaaa-0000-0000-0000-000000000001";
const BOOKING_ID_2 = "aaaaaaaa-0000-0000-0000-000000000002";
const CUSTOMER_PHONE = "+14045550199";
const CREW_MEMBER_ID = "cccccccc-0000-0000-0000-000000000001";
const DISPATCH_ID = "dddddddd-0000-0000-0000-000000000001";

const PROVIDER_CTX = {
  conversationId: "conv-1",
  mode: "provider_dm" as const,
  channel: "sms" as const,
  tenantId: "tenant-1",
  actorId: "actor-1",
  role: "provider" as const,
  participants: [],
  scopedToProviderProfileId: null,
};

const CREW_CTX = {
  ...PROVIDER_CTX,
  mode: "crew_dm" as const,
  role: "crew" as const,
  actorId: "actor-crew-1",
};

const TEAM_CREW_CTX = {
  ...PROVIDER_CTX,
  mode: "team_group" as const,
  role: "crew" as const,
  actorId: "actor-crew-1",
};

beforeEach(() => {
  vi.clearAllMocks();
  mockRequireCtx.mockReturnValue(PROVIDER_CTX);
  mockGetProviderSnapshot.mockResolvedValue({ businessName: "Patel Plumbing" });
  mockDeliverCustomerSms.mockResolvedValue({ ok: true, channel: "sms", messageId: "msg-1" });
  mockSyncCrewDispatchStatus.mockResolvedValue({ updated: 1 });
  mockResolvePublicCrewMemberId.mockResolvedValue(CREW_MEMBER_ID);
  mockPreferencesFindUnique.mockResolvedValue(null);
  mockCommunicationEnabled.mockImplementation(
    ({ channelPolicy }: { channelPolicy?: { customerCommunication?: { statusUpdates?: boolean } } }) =>
      ({
        enabled: channelPolicy?.customerCommunication?.statusUpdates !== false,
        bodyOverride: null,
      }),
  );
});

describe("markJobStatus: ack first, side effects on Inngest", () => {
  function lastSideEffectsEvent() {
    const calls = vi.mocked(inngest.send).mock.calls;
    const match = calls
      .map((c) => c[0] as { name?: string; data?: Record<string, unknown> })
      .find((e) => e.name === "comms/job.status-side-effects");
    return match ?? null;
  }

  it("on_my_way returns ok and enqueues side effects without sending SMS", async () => {
    mockTransitionBookingStatus.mockResolvedValueOnce({
      newStatus: "accepted",
      customerFirstName: "Karen",
      customerPhone: CUSTOMER_PHONE,
    });

    const result = await handler(
      { transition: "on_my_way", bookingId: BOOKING_ID },
      null,
    );

    expect(result).toMatch(/^OK:/);
    expect(result).toContain("on the way");
    expect(mockDeliverCustomerSms).not.toHaveBeenCalled();
    expect(vi.mocked(sendBookingInvite)).not.toHaveBeenCalled();
    const event = lastSideEffectsEvent();
    expect(event).toBeTruthy();
    expect(event!.data).toEqual({
      tenantId: "tenant-1",
      bookingId: BOOKING_ID,
      transition: "on_my_way",
      conversationId: "conv-1",
      customerPhone: CUSTOMER_PHONE,
      customerFirstName: "Karen",
    });
  });

  it("job_complete returns ok and enqueues side effects without sending SMS", async () => {
    mockTransitionBookingStatus.mockResolvedValueOnce({
      newStatus: "completed",
      customerFirstName: "Karen",
      customerPhone: CUSTOMER_PHONE,
    });

    const result = await handler(
      { transition: "job_complete", bookingId: BOOKING_ID },
      null,
    );

    expect(result).toMatch(/^OK:/);
    expect(result).toContain("completed");
    expect(mockDeliverCustomerSms).not.toHaveBeenCalled();
    const event = lastSideEffectsEvent();
    expect(event!.data).toMatchObject({
      bookingId: BOOKING_ID,
      transition: "job_complete",
      customerPhone: CUSTOMER_PHONE,
    });
  });

  it("resolves job_cancel to the named customer's booking, not the nearest job", async () => {
    mockLookupCustomer.mockResolvedValueOnce([
      {
        customerProfileId: "cp-karen",
        firstName: "Karen",
        lastName: "Williams",
      },
    ]);
    mockGetNextActiveBookingForCustomer.mockResolvedValueOnce({
      id: BOOKING_ID_2,
      customerFirstName: "Karen",
      scheduledAt: new Date(),
    });
    mockTransitionBookingStatus.mockResolvedValueOnce({
      newStatus: "cancelled",
      customerFirstName: "Karen",
      customerPhone: CUSTOMER_PHONE,
    });

    await handler(
      { transition: "job_cancel", customerName: "Karen Williams" },
      null,
    );

    expect(mockGetNextActiveBooking).not.toHaveBeenCalled();
    expect(mockGetNextActiveBookingForCustomer).toHaveBeenCalledWith(
      "tenant-1",
      expect.objectContaining({
        customerProfileId: "cp-karen",
        name: "Karen Williams",
      }),
    );
    expect(mockTransitionBookingStatus).toHaveBeenCalledWith(
      "tenant-1",
      BOOKING_ID_2,
      "job_cancel",
    );
  });

  it("job_cancel still enqueues calendar cancel side effects, no SMS from the tool", async () => {
    mockTransitionBookingStatus.mockResolvedValueOnce({
      newStatus: "cancelled",
      customerFirstName: "Karen",
      customerPhone: CUSTOMER_PHONE,
    });

    await handler(
      { transition: "job_cancel", bookingId: BOOKING_ID },
      null,
    );

    expect(mockDeliverCustomerSms).not.toHaveBeenCalled();
    expect(vi.mocked(sendBookingCancel)).not.toHaveBeenCalled();
    expect(lastSideEffectsEvent()?.data).toMatchObject({
      transition: "job_cancel",
      bookingId: BOOKING_ID,
    });
  });

  it("inngest.send failure → tool still returns success", async () => {
    mockTransitionBookingStatus.mockResolvedValueOnce({
      newStatus: "accepted",
      customerFirstName: "Karen",
      customerPhone: CUSTOMER_PHONE,
    });
    vi.mocked(inngest.send).mockRejectedValueOnce(new Error("inngest down"));

    const result = await handler(
      { transition: "on_my_way", bookingId: BOOKING_ID },
      null,
    );

    expect(result).toContain("on the way");
  });

  it("auto-selects next active booking when bookingId omitted", async () => {
    mockGetNextActiveBooking.mockResolvedValueOnce({
      id: BOOKING_ID,
      customerFirstName: "Karen",
    });
    mockTransitionBookingStatus.mockResolvedValueOnce({
      newStatus: "accepted",
      customerFirstName: "Karen",
      customerPhone: CUSTOMER_PHONE,
    });

    const result = await handler({ transition: "on_my_way" }, null);

    expect(result).toContain("Karen");
    expect(mockTransitionBookingStatus).toHaveBeenCalledWith(
      "tenant-1",
      BOOKING_ID,
      "on_my_way",
    );
    expect(mockGetCrewNextActiveBooking).not.toHaveBeenCalled();
  });

  it("provider on_my_way syncs crew_dispatches for the booking (tenant-wide)", async () => {
    mockTransitionBookingStatus.mockResolvedValueOnce({
      newStatus: "accepted",
      customerFirstName: "Karen",
      customerPhone: null,
    });

    await handler({ transition: "on_my_way", bookingId: BOOKING_ID }, null);

    expect(mockSyncCrewDispatchStatus).toHaveBeenCalledWith("tenant-1", "on_my_way", {
      bookingId: BOOKING_ID,
      crewMemberId: null,
    });
  });

  it("job_start writes in_progress and syncs crew as start, not travel", async () => {
    mockTransitionBookingStatus.mockResolvedValueOnce({
      newStatus: "in_progress",
      customerFirstName: "Karen",
      customerPhone: CUSTOMER_PHONE,
    });

    const result = await handler(
      { transition: "job_start", bookingId: BOOKING_ID },
      null,
    );

    expect(result).toMatch(/^OK:/);
    expect(result).toContain("in progress");
    expect(mockTransitionBookingStatus).toHaveBeenCalledWith(
      "tenant-1",
      BOOKING_ID,
      "job_start",
    );
    expect(mockSyncCrewDispatchStatus).toHaveBeenCalledWith("tenant-1", "job_start", {
      bookingId: BOOKING_ID,
      crewMemberId: null,
    });
    expect(lastSideEffectsEvent()?.data).toMatchObject({
      transition: "job_start",
      bookingId: BOOKING_ID,
    });
  });
});

describe("markJobStatus — crew_dm / team_group crew scope", () => {
  it("crew role without bookingId uses getCrewNextActiveBooking, not tenant-wide", async () => {
    mockRequireCtx.mockReturnValue(CREW_CTX);
    mockGetCrewNextActiveBooking.mockResolvedValueOnce({
      status: "booking",
      bookingId: BOOKING_ID,
      customerFirstName: "Karen",
      scheduledAt: new Date("2026-07-12T14:00:00Z"),
      dispatchId: DISPATCH_ID,
      crewMemberId: CREW_MEMBER_ID,
    });
    mockTransitionBookingStatus.mockResolvedValueOnce({
      newStatus: "accepted",
      customerFirstName: "Karen",
      customerPhone: null,
    });

    const result = await handler({ transition: "on_my_way" }, null);

    expect(result).toContain("Karen");
    expect(mockGetCrewNextActiveBooking).toHaveBeenCalledWith("tenant-1", "actor-crew-1");
    expect(mockGetNextActiveBooking).not.toHaveBeenCalled();
    expect(mockSyncCrewDispatchStatus).toHaveBeenCalledWith("tenant-1", "on_my_way", {
      bookingId: BOOKING_ID,
      crewMemberId: CREW_MEMBER_ID,
    });
  });

  it("team_group + role=crew also uses crew-scoped resolver", async () => {
    mockRequireCtx.mockReturnValue(TEAM_CREW_CTX);
    mockGetCrewNextActiveBooking.mockResolvedValueOnce({
      status: "booking",
      bookingId: BOOKING_ID,
      customerFirstName: "Luis",
      scheduledAt: new Date("2026-07-12T15:00:00Z"),
      dispatchId: DISPATCH_ID,
      crewMemberId: CREW_MEMBER_ID,
    });
    mockTransitionBookingStatus.mockResolvedValueOnce({
      newStatus: "completed",
      customerFirstName: "Luis",
      customerPhone: null,
    });

    await handler({ transition: "job_complete" }, null);

    expect(mockGetCrewNextActiveBooking).toHaveBeenCalledWith("tenant-1", "actor-crew-1");
    expect(mockGetNextActiveBooking).not.toHaveBeenCalled();
    expect(mockSyncCrewDispatchStatus).toHaveBeenCalledWith("tenant-1", "job_complete", {
      bookingId: BOOKING_ID,
      crewMemberId: CREW_MEMBER_ID,
    });
  });

  it("ambiguous crew dispatches → disambiguation message, no write", async () => {
    mockRequireCtx.mockReturnValue(CREW_CTX);
    mockGetCrewNextActiveBooking.mockResolvedValueOnce({
      status: "ambiguous",
      crewMemberId: CREW_MEMBER_ID,
      options: [
        {
          dispatchId: DISPATCH_ID,
          bookingId: BOOKING_ID,
          clientFirstName: "Karen",
          scheduledAt: new Date("2026-07-12T14:00:00Z"),
        },
        {
          dispatchId: "dddddddd-0000-0000-0000-000000000002",
          bookingId: BOOKING_ID_2,
          clientFirstName: "Sam",
          scheduledAt: new Date("2026-07-12T16:00:00Z"),
        },
      ],
    });

    const result = await handler({ transition: "on_my_way" }, null);

    expect(result).toMatch(/Multiple active jobs/i);
    expect(result).toContain(BOOKING_ID);
    expect(result).toContain(BOOKING_ID_2);
    expect(mockTransitionBookingStatus).not.toHaveBeenCalled();
    expect(mockSyncCrewDispatchStatus).not.toHaveBeenCalled();
  });

  it("dispatch_only (no booking_id) → syncs dispatch, skips booking transition", async () => {
    mockRequireCtx.mockReturnValue(CREW_CTX);
    mockGetCrewNextActiveBooking.mockResolvedValueOnce({
      status: "dispatch_only",
      dispatchId: DISPATCH_ID,
      customerFirstName: "Pat",
      scheduledAt: new Date("2026-07-12T14:00:00Z"),
      crewMemberId: CREW_MEMBER_ID,
    });

    const result = await handler({ transition: "on_my_way" }, null);

    expect(result).toMatch(/^OK:.*Assignment.*on the way/i);
    expect(mockTransitionBookingStatus).not.toHaveBeenCalled();
    expect(mockSyncCrewDispatchStatus).toHaveBeenCalledWith("tenant-1", "on_my_way", {
      dispatchId: DISPATCH_ID,
      crewMemberId: CREW_MEMBER_ID,
    });
  });

  it("crew with explicit bookingId still scopes dispatch sync to crew member", async () => {
    mockRequireCtx.mockReturnValue(CREW_CTX);
    mockTransitionBookingStatus.mockResolvedValueOnce({
      newStatus: "accepted",
      customerFirstName: "Karen",
      customerPhone: null,
    });

    await handler({ transition: "on_my_way", bookingId: BOOKING_ID }, null);

    expect(mockResolvePublicCrewMemberId).toHaveBeenCalledWith("tenant-1", "actor-crew-1");
    expect(mockGetCrewNextActiveBooking).not.toHaveBeenCalled();
    expect(mockSyncCrewDispatchStatus).toHaveBeenCalledWith("tenant-1", "on_my_way", {
      bookingId: BOOKING_ID,
      crewMemberId: CREW_MEMBER_ID,
    });
  });

  it("crew not_found → friendly message, no write", async () => {
    mockRequireCtx.mockReturnValue(CREW_CTX);
    mockGetCrewNextActiveBooking.mockResolvedValueOnce({
      status: "not_found",
      reason: "no_active_dispatch",
    });

    const result = await handler({ transition: "job_complete" }, null);

    expect(result).toMatch(/No active job assigned/i);
    expect(mockTransitionBookingStatus).not.toHaveBeenCalled();
  });
});
