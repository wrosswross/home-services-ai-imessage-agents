import { describe, it, expect, vi, beforeEach } from "vitest";

const mockSendUpdate = vi.hoisted(() => vi.fn());
const mockNotifyProvider = vi.hoisted(() => vi.fn());
const mockLoadFacts = vi.hoisted(() => vi.fn());
const mockPrimaryConv = vi.hoisted(() => vi.fn());
const mockMergeFacts = vi.hoisted(() => vi.fn());
const mockSyncBooking = vi.hoisted(() => vi.fn());
const mockUpsertInviteRow = vi.hoisted(() => vi.fn());
const mockFindUpcoming = vi.hoisted(() => vi.fn());
const mockGroupScope = vi.hoisted(() => vi.fn());
const mockUpdateScheduledAt = vi.hoisted(() => vi.fn());
const mockInngestSend = vi.hoisted(() => vi.fn());

vi.mock("@/lib/context", () => ({
  requireCtx: vi.fn(() => ({
    tenantId: "tenant-A",
    conversationId: "conv-email",
    mode: "homeowner_dm",
    channel: "email",
    actorId: "actor-customer",
    role: "homeowner",
    participants: [],
    scopedToProviderProfileId: null,
  })),
}));
vi.mock("@/lib/logger", () => ({ logger: { warn: vi.fn(), error: vi.fn() } }));
vi.mock("@/lib/prisma", () => ({
  prisma: {
    channelEndpoint: {
      findFirst: vi.fn().mockResolvedValue({
        address: "jobs@patel-plumbing.village.agentmail.to",
      }),
    },
  },
}));
vi.mock("@/lib/calendar/calendar-outbound", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/calendar/calendar-outbound")>();
  return {
    ...actual,
    sendCalendarUpdateEmail: mockSendUpdate,
  };
});
vi.mock("@/lib/calendar/notify-provider-scheduling", () => ({
  notifyProviderSchedulingIssue: mockNotifyProvider,
}));
vi.mock("@/lib/calendar/notify-schedule-change", () => ({
  notifyScheduleChange: mockNotifyProvider,
}));
vi.mock("@/lib/calendar/scheduling-email-thread", () => ({
  loadCalendarFactsForConversation: mockLoadFacts,
  primaryCalendarFactsConversationId: mockPrimaryConv,
}));
vi.mock("@/lib/calendar/calendar-facts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/calendar/calendar-facts")>();
  return {
    ...actual,
    mergeCollectedFacts: mockMergeFacts,
    calendarFactsToRecord: vi.fn((f: Record<string, unknown>) => f),
  };
});
vi.mock("@/lib/calendar/sync-booking-from-invite", () => ({
  syncBookingFromCalendarInvite: mockSyncBooking,
}));
vi.mock("@/lib/calendar/booking-invite-dispatch", () => ({
  upsertBookingCalendarInviteFromAgent: mockUpsertInviteRow,
}));
vi.mock("@/lib/calendar/thread-customer-bookings", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/lib/calendar/thread-customer-bookings")>();
  return {
    ...actual,
    findUpcomingCustomerBookings: mockFindUpcoming,
    groupCustomerScope: mockGroupScope,
  };
});
vi.mock("@/lib/provider/public-write", () => ({
  updateBookingScheduledAt: mockUpdateScheduledAt,
}));
vi.mock("@/lib/inngest", () => ({ inngest: { send: mockInngestSend } }));
vi.mock("@/lib/provider/provider-data", () => ({
  getProviderSnapshot: vi.fn().mockResolvedValue({ state: "GA", businessName: "Patel Plumbing" }),
  getRecurringAvailability: vi.fn().mockResolvedValue([
    { dayOfWeek: 4, startTime: "09:00", endTime: "17:00", isActive: true, bufferMinutes: 15 },
  ]),
  getBookingsInRange: vi.fn().mockResolvedValue([]),
}));
vi.mock("@/lib/scheduling/timezone", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/scheduling/timezone")>();
  return {
    ...actual,
    getProviderTimezone: vi.fn().mockResolvedValue("America/New_York"),
  };
});

import { rescheduleCalendarInvite } from "@/lib/tools/provider/reschedule-calendar-invite";

const handler = (
  rescheduleCalendarInvite as { handler: (i: unknown, o: unknown) => Promise<string> }
).handler;

const EXISTING = {
  uid: "uid-123@mail.village.example.com",
  sequence: 0,
  title: "Quote visit - Nora Flanagan",
  startIso: "2026-06-04T14:00:00-04:00",
  durationMinutes: 60,
  attendeeEmails: ["avery@village.example.com"],
  bookingId: "booking-nora",
};

beforeEach(() => {
  vi.clearAllMocks();
  mockLoadFacts.mockResolvedValue({ facts: {}, calendar: EXISTING });
  mockPrimaryConv.mockResolvedValue("conv-email");
  mockSendUpdate.mockResolvedValue({ ok: true });
  mockMergeFacts.mockResolvedValue(undefined);
  mockNotifyProvider.mockResolvedValue({ ok: true });
  mockSyncBooking.mockResolvedValue({ status: "saved", bookingId: "booking-nora", created: true, calendarVisible: true });
  mockUpsertInviteRow.mockResolvedValue(undefined);
  mockFindUpcoming.mockResolvedValue([]);
  mockGroupScope.mockResolvedValue({ phones: ["+14151000001"], emails: ["remy@example.com"] });
  mockUpdateScheduledAt.mockResolvedValue(undefined);
  mockInngestSend.mockResolvedValue({ ids: ["evt-1"] });
});

describe("reschedule_calendar_invite (customer email thread)", () => {
  it("auto-updates when slot is open", async () => {
    const result = await handler({ startIso: "2026-06-04T15:30:00-04:00" }, null);

    expect(result).toContain("updated calendar invite");
    expect(mockSendUpdate).toHaveBeenCalled();
    expect(mockNotifyProvider).toHaveBeenCalled();
  });

  it("moves the linked Village booking scheduled_at", async () => {
    await handler({ startIso: "2026-06-04T15:30:00-04:00" }, null);

    expect(mockSyncBooking).toHaveBeenCalledWith(
      expect.objectContaining({
        tenantId: "tenant-A",
        existingBookingId: "booking-nora",
        startIso: "2026-06-04T15:30:00-04:00",
      }),
    );
    // Upserts invite row so dashboard reschedule can reuse the same UID.
    // Does NOT emit booking.rescheduled (agent already emailed the UPDATE).
    expect(mockUpsertInviteRow).toHaveBeenCalledWith(
      expect.objectContaining({
        bookingId: "booking-nora",
        uid: EXISTING.uid,
        sequence: 1,
        status: "active",
      }),
    );
  });

  it("repairs a missing booking_id by creating one", async () => {
    mockLoadFacts.mockResolvedValue({
      facts: {},
      calendar: { ...EXISTING, bookingId: undefined },
    });
    mockSyncBooking.mockResolvedValue({ status: "saved", bookingId: "booking-repaired", created: true, calendarVisible: true });

    await handler({ startIso: "2026-06-04T15:30:00-04:00" }, null);

    expect(mockSyncBooking).toHaveBeenCalledWith(
      expect.objectContaining({ existingBookingId: null }),
    );
    expect(mockMergeFacts).toHaveBeenCalledWith(
      "conv-email",
      expect.objectContaining({ bookingId: "booking-repaired" }),
    );
  });

  it("notifies provider privately when slot is outside hours", async () => {
    const result = await handler({ startIso: "2026-06-04T20:00:00-04:00" }, null);

    expect(result).toContain("isn't available");
    expect(mockNotifyProvider).toHaveBeenCalled();
    expect(mockSendUpdate).not.toHaveBeenCalled();
    expect(mockSyncBooking).not.toHaveBeenCalled();
  });
});

describe("reschedule_calendar_invite (provider_dm)", () => {
  beforeEach(async () => {
    const { requireCtx } = await import("@/lib/context");
    vi.mocked(requireCtx).mockReturnValue({
      tenantId: "tenant-A",
      conversationId: "conv-provider",
      mode: "provider_dm",
      channel: "sms",
      actorId: "actor-1",
      role: "provider",
      participants: [],
      scopedToProviderProfileId: null,
    });
  });

  it("does not SMS provider on conflict when provider initiated", async () => {
    const result = await handler({ startIso: "2026-06-04T20:00:00-04:00" }, null);

    expect(result).toContain("Can't auto-move");
    expect(mockNotifyProvider).not.toHaveBeenCalled();
    expect(mockSendUpdate).not.toHaveBeenCalled();
  });

  it("confirms 1pm ET, not UTC hours as 5pm (1pm rendered as 5pm ET, 2026-09-11)", async () => {
    const { getRecurringAvailability } = await import("@/lib/provider/provider-data");
    vi.mocked(getRecurringAvailability).mockResolvedValueOnce([
      {
        dayOfWeek: 3,
        startTime: "09:00",
        endTime: "17:00",
        isActive: true,
        bufferMinutes: 15,
      },
    ]);
    mockLoadFacts.mockResolvedValue({
      facts: {},
      calendar: { ...EXISTING, title: "Remy <> Avery's Home Services" },
    });

    const result = await handler({ startIso: "2026-09-16T13:00:00-04:00" }, null);

    expect(result).toBe(
      "Moved Remy <> Avery's Home Services to Wed, Sep 16 at 1pm ET, invite updated.",
    );
    expect(mockSendUpdate).toHaveBeenCalled();
  });

  it("refuses to move Bryce's invite when the title names Remy", async () => {
    mockLoadFacts.mockResolvedValue({
      facts: {},
      calendar: {
        ...EXISTING,
        title: "Bryce Tran <> Avery's Home Services",
        attendeeEmails: ["blake.rivers45@example.com"],
      },
    });

    const result = await handler(
      {
        title: "Remy <> Avery's Home Services",
        startIso: "2026-09-16T13:00:00-04:00",
      },
      null,
    );

    expect(result.startsWith("FAILED:")).toBe(true);
    expect(result).toContain("Bryce Tran");
    expect(result).toContain("Remy");
    expect(mockSendUpdate).not.toHaveBeenCalled();
    expect(mockSyncBooking).not.toHaveBeenCalled();
  });
});

// Jobs made in the dashboard leave no invite facts on the thread. The tool used
// to answer "use send_calendar_invite", and the agent booked a duplicate.
describe("reschedule_calendar_invite with no invite on the thread", () => {
  const THURSDAY_330 = "2026-06-04T15:30:00-04:00";
  const DASHBOARD_JOB = {
    id: "booking-dashboard",
    // Stored wall-clock: Thu Jun 4, 9am provider time.
    scheduledAt: new Date("2026-06-04T09:00:00.000Z"),
    durationMinutes: 90,
    serviceLabel: "Two Maintenance Washes",
    customerName: "Remy",
    customerEmail: "remy@example.com",
    address: { line1: "12 Elm St", line2: null, city: "Decatur", state: "GA", zip: "30030" },
  };

  function useGroup(role: "provider" | "homeowner") {
    return import("@/lib/context").then(({ requireCtx }) =>
      vi.mocked(requireCtx).mockReturnValue({
        tenantId: "tenant-A",
        conversationId: "conv-group",
        mode: "customer_group",
        channel: "sms",
        actorId: role === "provider" ? "actor-1" : "actor-remy",
        role,
        participants: [],
        scopedToProviderProfileId: null,
      }),
    );
  }

  beforeEach(() => {
    mockLoadFacts.mockResolvedValue({ facts: {}, calendar: null });
  });

  it("moves the customer's one upcoming booking in place", async () => {
    await useGroup("provider");
    mockFindUpcoming.mockResolvedValue([DASHBOARD_JOB]);

    const result = await handler({ startIso: THURSDAY_330 }, null);

    expect(result).toBe("Moved Remy to Thu, Jun 4 at 3:30pm ET, invite updated.");
    expect(result).not.toContain("send_calendar_invite");
    expect(mockFindUpcoming).toHaveBeenCalledWith(
      "tenant-A",
      expect.objectContaining({ phones: ["+14151000001"], emails: ["remy@example.com"] }),
      expect.any(Date),
    );
    // Stored as the provider's clock face, duration kept from the job.
    expect(mockUpdateScheduledAt).toHaveBeenCalledWith(
      "tenant-A",
      "booking-dashboard",
      new Date("2026-06-04T15:30:00.000Z"),
      { durationMinutes: 90, confirmUnusual: false, acceptedConsent: false },
    );
    // Nothing new is booked and no invite flow runs.
    expect(mockSyncBooking).not.toHaveBeenCalled();
    expect(mockSendUpdate).not.toHaveBeenCalled();
    expect(mockMergeFacts).toHaveBeenCalledWith(
      "conv-group",
      expect.objectContaining({ booking_id: "booking-dashboard" }),
    );
    expect(mockInngestSend).toHaveBeenCalledWith(
      expect.objectContaining({
        name: "comms/booking.rescheduled",
        data: expect.objectContaining({
          bookingId: "booking-dashboard",
          scheduledAt: "2026-06-04T15:30:00.000Z",
          previousScheduledAt: "2026-06-04T09:00:00.000Z",
          customerEmail: "remy@example.com",
        }),
      }),
    );
    // Same key booking-reschedule-notify derives, so the provider is not texted twice.
    expect(mockNotifyProvider).toHaveBeenCalledWith(
      expect.objectContaining({
        bookingId: "booking-dashboard",
        idempotencyKey: "reschedule-success:booking-dashboard:2026-06-04T15:30:00.000Z",
        skipProvider: true,
      }),
    );
  });

  it("asks which visit when the customer has two, and changes nothing", async () => {
    await useGroup("provider");
    mockFindUpcoming.mockResolvedValue([
      DASHBOARD_JOB,
      {
        ...DASHBOARD_JOB,
        id: "booking-second",
        serviceLabel: "Gutter cleaning",
        scheduledAt: new Date("2026-06-11T13:00:00.000Z"),
      },
    ]);

    const result = await handler({ startIso: THURSDAY_330 }, null);

    expect(result).toContain("Nothing was moved");
    expect(result).toContain("Two Maintenance Washes, Thu, Jun 4 at 9am ET");
    expect(result).toContain("Gutter cleaning");
    expect(result).toContain("bookingId: booking-second");
    expect(mockUpdateScheduledAt).not.toHaveBeenCalled();
    expect(mockSyncBooking).not.toHaveBeenCalled();
    expect(mockInngestSend).not.toHaveBeenCalled();
  });

  it("moves the visit the follow-up turn picked by bookingId", async () => {
    await useGroup("provider");
    mockFindUpcoming.mockResolvedValue([
      DASHBOARD_JOB,
      { ...DASHBOARD_JOB, id: "booking-second", scheduledAt: new Date("2026-06-11T13:00:00.000Z") },
    ]);

    await handler({ startIso: THURSDAY_330, bookingId: "booking-second" }, null);

    expect(mockUpdateScheduledAt).toHaveBeenCalledWith(
      "tenant-A",
      "booking-second",
      expect.any(Date),
      expect.anything(),
    );
  });

  it("never suggests a new invite when there is no booking", async () => {
    await useGroup("provider");

    const result = await handler({ startIso: THURSDAY_330 }, null);

    expect(result).toContain("No upcoming booking found for this customer");
    expect(result).toContain("Do not create a new visit");
    expect(result).not.toContain("send_calendar_invite");
    expect(mockUpdateScheduledAt).not.toHaveBeenCalled();
  });

  it("routes a customer's move into a conflict to the provider instead", async () => {
    await useGroup("homeowner");
    mockFindUpcoming.mockResolvedValue([DASHBOARD_JOB]);

    // 8pm Thursday is outside the 9-5 hours on file.
    const result = await handler(
      { startIso: "2026-06-04T20:00:00-04:00", forceApprove: true },
      null,
    );

    expect(result).toContain("isn't available");
    expect(mockUpdateScheduledAt).not.toHaveBeenCalled();
    expect(mockNotifyProvider).toHaveBeenCalledWith(
      expect.objectContaining({
        bookingId: "booking-dashboard",
        pendingRequest: expect.objectContaining({ bookingId: "booking-dashboard" }),
      }),
    );
  });

  it("lets the provider's 1:1 approve a pending request on that booking", async () => {
    const { requireCtx } = await import("@/lib/context");
    vi.mocked(requireCtx).mockReturnValue({
      tenantId: "tenant-A",
      conversationId: "conv-provider",
      mode: "provider_dm",
      channel: "sms",
      actorId: "actor-1",
      role: "provider",
      participants: [],
      scopedToProviderProfileId: null,
    });
    mockLoadFacts.mockResolvedValue({
      facts: { pending_reschedule_request: { bookingId: "booking-dashboard" } },
      calendar: null,
    });
    mockFindUpcoming.mockResolvedValue([DASHBOARD_JOB]);

    const result = await handler(
      { startIso: "2026-06-04T20:00:00-04:00", forceApprove: true },
      null,
    );

    expect(mockFindUpcoming).toHaveBeenCalledWith(
      "tenant-A",
      expect.objectContaining({ bookingIds: ["booking-dashboard"] }),
      expect.any(Date),
    );
    expect(mockUpdateScheduledAt).toHaveBeenCalled();
    expect(result.startsWith("Moved Remy to")).toBe(true);
  });
});
