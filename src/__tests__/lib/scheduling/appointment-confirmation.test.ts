import { describe, it, expect, vi, beforeEach } from "vitest";
import { Prisma } from "@prisma/client";

const mockQueryRaw = vi.hoisted(() => vi.fn());
const mockOutboundCreate = vi.hoisted(() => vi.fn());
const mockDeliveryCreate = vi.hoisted(() => vi.fn());
const mockDeliveryUpdate = vi.hoisted(() => vi.fn());
const mockTransaction = vi.hoisted(() => vi.fn());
const mockConversationFindFirst = vi.hoisted(() => vi.fn());
const mockNotifyScheduleChange = vi.hoisted(() => vi.fn());
const mockSendBookingInvite = vi.hoisted(() => vi.fn());
const mockGetProviderTimezone = vi.hoisted(() => vi.fn());
const mockIsWithinHours = vi.hoisted(() => vi.fn());
const mockNextWindow = vi.hoisted(() => vi.fn());
const mockPreferencesFindUnique = vi.hoisted(() => vi.fn());
const mockCommunicationEnabled = vi.hoisted(() => vi.fn());
const mockEventFindFirst = vi.hoisted(() => vi.fn());

vi.mock("@/lib/prisma", () => ({
  prisma: {
    $queryRaw: mockQueryRaw,
    $transaction: mockTransaction,
    conversation: { findFirst: mockConversationFindFirst },
    conversationEvent: { findFirst: mockEventFindFirst },
    providerPreferences: { findUnique: mockPreferencesFindUnique },
  },
}));

vi.mock("@/lib/provider/customer-communication-overrides", () => ({
  resolveCustomerCommunicationForBooking: mockCommunicationEnabled,
}));

vi.mock("@/lib/calendar/notify-schedule-change", () => ({
  notifyScheduleChange: mockNotifyScheduleChange,
}));

vi.mock("@/lib/calendar/job-calendar", () => ({
  sendBookingInvite: mockSendBookingInvite,
}));

vi.mock("@/lib/scheduling/timezone", async () => {
  const actual = await vi.importActual<typeof import("@/lib/scheduling/timezone")>(
    "@/lib/scheduling/timezone",
  );
  return {
    ...actual,
    getProviderTimezone: mockGetProviderTimezone,
  };
});

vi.mock("@/lib/delivery/proactive-sms-budget", () => ({
  isWithinProactiveSendHours: mockIsWithinHours,
  nextProactiveSendWindowStart: mockNextWindow,
}));

const mockLoadAndResolveSend = vi.hoisted(() => vi.fn());
vi.mock("@/lib/messaging/gate-customer-send", async () => {
  const actual = await vi.importActual<
    typeof import("@/lib/messaging/gate-customer-send")
  >("@/lib/messaging/gate-customer-send");
  return {
    ...actual,
    loadAndResolveSend: mockLoadAndResolveSend,
  };
});

vi.mock("@/lib/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

import {
  CONFIRMATION_WINDOW_END_HOURS,
  confirmationWallClockDiscoveryBounds,
  confirmationWallClockWindowBounds,
  queueAppointmentConfirmationsForTenant,
} from "@/lib/scheduling/appointment-confirmation";

const BOOKING_ID = "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb";
const TENANT_ID = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";

beforeEach(() => {
  vi.clearAllMocks();
  mockGetProviderTimezone.mockResolvedValue("UTC");
  mockIsWithinHours.mockResolvedValue(true);
  mockNextWindow.mockResolvedValue(new Date("2026-08-12T09:00:00.000Z"));
  mockOutboundCreate.mockResolvedValue({ id: "out-1" });
  mockDeliveryCreate.mockResolvedValue({ id: "delivery-1" });
  mockDeliveryUpdate.mockResolvedValue({ id: "delivery-1" });
  mockTransaction.mockImplementation(
    async (
      callback: (tx: {
        bookingCommunicationDelivery: {
          create: typeof mockDeliveryCreate;
          update: typeof mockDeliveryUpdate;
        };
        outboundQueueItem: { create: typeof mockOutboundCreate };
      }) => unknown,
    ) =>
      callback({
        bookingCommunicationDelivery: {
          create: mockDeliveryCreate,
          update: mockDeliveryUpdate,
        },
        outboundQueueItem: { create: mockOutboundCreate },
      }),
  );
  mockConversationFindFirst.mockResolvedValue({ id: "provider-conv-1" });
  mockNotifyScheduleChange.mockResolvedValue({ ok: true });
  mockSendBookingInvite.mockResolvedValue(undefined);
  mockQueryRaw.mockResolvedValue([
    {
      id: BOOKING_ID,
      scheduled_at: new Date("2026-08-12T15:00:00.000Z"),
      customer_id: "cccccccc-cccc-cccc-cccc-cccccccccccc",
      customer_phone: "+15551234567",
      customer_first_name: "Karen",
      address_line_1: "1 Main St",
      city: "Atlanta",
      service_category_name: "Lawn care",
    },
  ]);
  mockPreferencesFindUnique.mockResolvedValue(null);
  mockCommunicationEnabled.mockResolvedValue({
    enabled: true,
    bodyOverride: null,
  });
  mockLoadAndResolveSend.mockResolvedValue({
    outcome: "send",
    reason: "allowed",
    channels: ["text"],
    sendAt: new Date("2026-08-11T15:00:00.000Z"),
  });
  mockEventFindFirst.mockResolvedValue(null);
});

describe("queueAppointmentConfirmationsForTenant", () => {
  it("queues T-24h confirmation SMS to the outbound queue for the group path", async () => {
    mockGetProviderTimezone.mockResolvedValueOnce("America/New_York");
    const now = new Date("2026-08-11T15:00:00.000Z");
    const queued = await queueAppointmentConfirmationsForTenant(TENANT_ID, now);

    expect(queued).toBe(1);
    expect(mockOutboundCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        tenantId: TENANT_ID,
        channel: "sms",
        trigger: "reminder",
        toPhone: "+15551234567",
        status: "approved",
        body: expect.stringContaining(
          "confirming Lawn care in Atlanta on Wed, Aug 12 at 3pm ET",
        ),
      }),
      select: { id: true },
    });
    const body = mockOutboundCreate.mock.calls[0]![0].data.body as string;
    expect(body).not.toMatch(/\d{4}-\d{2}-\d{2}T/);
    expect(mockDeliveryCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        tenantId: TENANT_ID,
        bookingId: BOOKING_ID,
        controlId: "appointmentConfirmations24h",
        status: "queued",
      }),
      select: { id: true },
    });
    expect(mockNotifyScheduleChange).toHaveBeenCalledWith(
      expect.objectContaining({
        tenantId: TENANT_ID,
        bookingId: BOOKING_ID,
        skipProvider: true,
        idempotencyKey: `t24h-crew:${BOOKING_ID}`,
      }),
    );
  });

  it("names the job the way the owner did, never the category Other", async () => {
    mockQueryRaw.mockResolvedValueOnce([
      {
        id: BOOKING_ID,
        scheduled_at: new Date("2026-08-12T15:00:00.000Z"),
        customer_id: "cccccccc-cccc-cccc-cccc-cccccccccccc",
        customer_phone: "+15551234567",
        customer_first_name: "Mitchell",
        address_line_1: "1 Main St",
        city: "Atlanta",
        custom_service_name: "Maintenance Washes",
        provider_service_name: null,
        service_category_name: "Other",
      },
    ]);

    const queued = await queueAppointmentConfirmationsForTenant(
      TENANT_ID,
      new Date("2026-08-11T15:00:00.000Z"),
    );

    expect(queued).toBe(1);
    const body = mockOutboundCreate.mock.calls[0]![0].data.body as string;
    expect(body).toContain("Hi Mitchell, confirming Maintenance Washes in Atlanta");
    expect(body).not.toMatch(/\bOther\b/);
  });

  it("says 'your appointment' when the only name is the category Other", async () => {
    mockQueryRaw.mockResolvedValueOnce([
      {
        id: BOOKING_ID,
        scheduled_at: new Date("2026-08-12T15:00:00.000Z"),
        customer_id: "cccccccc-cccc-cccc-cccc-cccccccccccc",
        customer_phone: "+15551234567",
        customer_first_name: "Mitchell",
        address_line_1: "1 Main St",
        city: "Atlanta",
        custom_service_name: "  ",
        provider_service_name: null,
        service_category_name: "Other",
      },
    ]);

    await queueAppointmentConfirmationsForTenant(
      TENANT_ID,
      new Date("2026-08-11T15:00:00.000Z"),
    );

    const body = mockOutboundCreate.mock.calls[0]![0].data.body as string;
    expect(body).toContain("confirming your appointment in Atlanta");
  });

  it("retries after an atomic reservation and queue write failure", async () => {
    mockTransaction.mockRejectedValueOnce(new Error("queue unavailable"));
    const first = await queueAppointmentConfirmationsForTenant(
      TENANT_ID,
      new Date("2026-08-11T15:00:00.000Z"),
    );
    const second = await queueAppointmentConfirmationsForTenant(
      TENANT_ID,
      new Date("2026-08-11T15:00:00.000Z"),
    );

    expect(first).toBe(0);
    expect(second).toBe(1);
    expect(mockTransaction).toHaveBeenCalledTimes(2);
  });

  it("skips when 24-hour confirmations are explicitly disabled", async () => {
    mockLoadAndResolveSend.mockResolvedValueOnce({
      outcome: "block",
      reason: "message_off",
      channels: [],
    });

    const queued = await queueAppointmentConfirmationsForTenant(
      TENANT_ID,
      new Date("2026-08-11T15:00:00.000Z"),
    );

    expect(queued).toBe(0);
    expect(mockQueryRaw).toHaveBeenCalled();
    expect(mockOutboundCreate).not.toHaveBeenCalled();
  });
});

const SCHEDULED_AT = new Date("2026-08-12T15:00:00.000Z");
const SAMPLE_BOOKING = {
  id: BOOKING_ID,
  scheduled_at: SCHEDULED_AT,
  customer_id: "cccccccc-cccc-cccc-cccc-cccccccccccc",
  customer_phone: "+15551234567",
  customer_first_name: "Karen",
  address_line_1: "1 Main St",
  city: "Atlanta",
  service_category_name: "Lawn care",
};

function queryRawFilteringBookings() {
  return vi.fn().mockImplementation(async (query: Prisma.Sql) => {
    const isoParams = query.values.filter(
      (v): v is string => typeof v === "string" && !Number.isNaN(Date.parse(v)),
    );
    const [windowStartStr, windowEndStr] = isoParams.slice(-2);
    const startMs = new Date(windowStartStr!).getTime();
    const endMs = new Date(windowEndStr!).getTime();
    const t = SCHEDULED_AT.getTime();
    return t >= startMs && t < endMs ? [SAMPLE_BOOKING] : [];
  });
}

describe("queueAppointmentConfirmationsForTenant window boundary", () => {
  beforeEach(() => {
    mockQueryRaw.mockImplementation(queryRawFilteringBookings());
  });

  it("does nothing just before the 23-25h window opens", async () => {
    const justBefore = new Date(
      SCHEDULED_AT.getTime() - CONFIRMATION_WINDOW_END_HOURS * 60 * 60 * 1000,
    );

    const queued = await queueAppointmentConfirmationsForTenant(TENANT_ID, justBefore);

    expect(queued).toBe(0);
    expect(mockOutboundCreate).not.toHaveBeenCalled();
  });

  it("queues exactly once just after the window opens", async () => {
    const justAfter = new Date(
      SCHEDULED_AT.getTime() - CONFIRMATION_WINDOW_END_HOURS * 60 * 60 * 1000 + 1,
    );

    const queued = await queueAppointmentConfirmationsForTenant(TENANT_ID, justAfter);

    expect(queued).toBe(1);
    expect(mockOutboundCreate).toHaveBeenCalledTimes(1);
  });

  it("is idempotent on a repeated just-after invocation", async () => {
    const justAfter = new Date(
      SCHEDULED_AT.getTime() - CONFIRMATION_WINDOW_END_HOURS * 60 * 60 * 1000 + 1,
    );

    const first = await queueAppointmentConfirmationsForTenant(TENANT_ID, justAfter);
    mockTransaction.mockRejectedValueOnce(
      new Prisma.PrismaClientKnownRequestError("duplicate", {
        code: "P2002",
        clientVersion: "6.0.0",
      }),
    );
    const second = await queueAppointmentConfirmationsForTenant(TENANT_ID, justAfter);

    expect(first).toBe(1);
    expect(second).toBe(0);
    expect(mockOutboundCreate).toHaveBeenCalledTimes(1);
  });
});

describe("queueAppointmentConfirmationsForTenant provider wall clock", () => {
  // SCHEDULED_AT is a stored wall-clock slot. For an America/New_York provider
  // in EDT its real start is 4 hours later, so the T-24h window opens 25 hours
  // before that real start, not 25 hours before the raw stored value.
  const realStartMs = SCHEDULED_AT.getTime() + 4 * 60 * 60 * 1000;
  const windowOpensMs =
    realStartMs - CONFIRMATION_WINDOW_END_HOURS * 60 * 60 * 1000;

  beforeEach(() => {
    mockGetProviderTimezone.mockResolvedValue("America/New_York");
    mockQueryRaw.mockImplementation(queryRawFilteringBookings());
  });

  it("does not fire 25 hours before the raw stored value (the old 4-hour-early send)", async () => {
    const oldOpen = new Date(
      SCHEDULED_AT.getTime() - CONFIRMATION_WINDOW_END_HOURS * 60 * 60 * 1000 + 1,
    );
    expect(await queueAppointmentConfirmationsForTenant(TENANT_ID, oldOpen)).toBe(0);
    expect(mockOutboundCreate).not.toHaveBeenCalled();
  });

  it("does nothing just before the window opens on the provider clock", async () => {
    expect(
      await queueAppointmentConfirmationsForTenant(TENANT_ID, new Date(windowOpensMs)),
    ).toBe(0);
  });

  it("queues just after the window opens on the provider clock", async () => {
    expect(
      await queueAppointmentConfirmationsForTenant(
        TENANT_ID,
        new Date(windowOpensMs + 1),
      ),
    ).toBe(1);
    expect(mockOutboundCreate).toHaveBeenCalledTimes(1);
  });
});

describe("confirmation window helpers", () => {
  it("expresses the window on the provider wall clock", () => {
    const now = new Date("2026-10-01T13:00:00.000Z"); // 9:00 AM EDT
    const { start, end } = confirmationWallClockWindowBounds(
      now,
      "America/New_York",
    );
    expect(start.toISOString()).toBe("2026-10-02T08:00:00.000Z");
    expect(end.toISOString()).toBe("2026-10-02T10:00:00.000Z");
  });

  it("discovery bounds cover every zone's wall-clock window", () => {
    const now = new Date("2026-10-01T13:00:00.000Z");
    const discovery = confirmationWallClockDiscoveryBounds(now);
    for (const tz of [
      "America/New_York",
      "America/Los_Angeles",
      "Pacific/Honolulu",
      "Pacific/Kiritimati",
    ]) {
      const w = confirmationWallClockWindowBounds(now, tz);
      expect(w.start.getTime()).toBeGreaterThanOrEqual(discovery.start.getTime());
      expect(w.end.getTime()).toBeLessThanOrEqual(discovery.end.getTime());
    }
  });
});

