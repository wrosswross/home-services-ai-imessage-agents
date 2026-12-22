import { describe, it, expect, vi, beforeEach } from "vitest";
vi.mock("@/lib/gateway/deps", async () =>
  (await import("@/__tests__/helpers/gateway-memory")).gatewayDepsModuleMock(),
);

const mockNotifyScheduleChange = vi.hoisted(() => vi.fn());
const mockNotifyCustomerBooking = vi.hoisted(() => vi.fn());
const mockGetProviderTimezone = vi.hoisted(() => vi.fn());
const mockQueryRaw = vi.hoisted(() => vi.fn());

vi.mock("@/lib/calendar/notify-schedule-change", () => ({
  notifyScheduleChange: mockNotifyScheduleChange,
}));

vi.mock("@/lib/delivery/notify-customer-booking", () => ({
  notifyCustomerBooking: mockNotifyCustomerBooking,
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

vi.mock("@/lib/prisma", () => ({
  prisma: { $queryRaw: mockQueryRaw },
}));

vi.mock("@/lib/logger", () => ({
  logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() },
}));

vi.mock("@/lib/inngest", () => ({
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

import { bookingRescheduleNotify } from "@/inngest/functions/booking-reschedule-notify";

function makeStep() {
  return {
    run: vi.fn(async (_name: string, fn: () => unknown) => fn()),
    sleep: vi.fn(async () => undefined),
    sleepUntil: vi.fn(async () => undefined),
  };
}

function getHandler() {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return (bookingRescheduleNotify as any)["fn"] as (args: {
    event: { data: Record<string, unknown> };
    step: ReturnType<typeof makeStep>;
  }) => Promise<unknown>;
}

const BASE_EVENT = {
  bookingId: "booking-1",
  providerProfileId: "tenant-1",
  customerEmail: "cust@example.com",
  scheduledAt: "2026-08-11T15:00:00.000Z",
  previousScheduledAt: "2026-08-11T13:00:00.000Z",
  durationMin: 60,
  address: {
    line1: "1 Main",
    line2: null,
    city: "Atlanta",
    state: "GA",
    zip: "30301",
  },
  service: "Lawn care",
};

beforeEach(() => {
  vi.clearAllMocks();
  mockNotifyScheduleChange.mockResolvedValue({ ok: true });
  mockNotifyCustomerBooking.mockResolvedValue({
    ok: true,
    isGroup: false,
    messageId: "msg-cust-1",
  });
  mockGetProviderTimezone.mockResolvedValue("America/New_York");
  mockQueryRaw.mockResolvedValue([{ phone: "+14045550100" }]);
});

describe("bookingRescheduleNotify", () => {
  it("invokes notifyScheduleChange once with shared agent idempotency key", async () => {
    const step = makeStep();
    const result = await getHandler()({
      event: { data: BASE_EVENT },
      step,
    });

    expect(mockNotifyScheduleChange).toHaveBeenCalledTimes(1);
    expect(mockNotifyScheduleChange).toHaveBeenCalledWith({
      tenantId: "tenant-1",
      bookingId: "booking-1",
      kind: "reschedule",
      summary: expect.stringContaining("Lawn care was moved to"),
      idempotencyKey: "reschedule-success:booking-1:2026-08-11T15:00:00.000Z",
    });
    expect(result).toEqual(
      expect.objectContaining({
        notifyResult: { ok: true },
      }),
    );
  });

  it("skips the owner's text when the owner made the change (weekly route), crew still hear", async () => {
    await getHandler()({
      event: { data: { ...BASE_EVENT, skipProviderNotice: true } },
      step: makeStep(),
    });
    expect(mockNotifyScheduleChange).toHaveBeenCalledWith(
      expect.objectContaining({ bookingId: "booking-1", skipProvider: true }),
    );
  });

  it("sends same-day customer SMS via notifyCustomerBooking", async () => {
    await getHandler()({
      event: { data: BASE_EVENT },
      step: makeStep(),
    });

    expect(mockNotifyCustomerBooking).toHaveBeenCalledTimes(1);
    expect(mockNotifyCustomerBooking).toHaveBeenCalledWith({
      tenantId: "tenant-1",
      phoneE164: "+14045550100",
      body:
        "Your Lawn care has been moved to Tue, Aug 11 at 3pm ET. " +
        "An updated calendar invite was also sent if we have your email.",
      idempotencyKey: "reschedule-customer-sms:booking-1:2026-08-11T15:00:00.000Z",
      kind: "booking_updated",
      bookingId: "booking-1",
      // The new slot lets the gateway debounce moves and drop a move back.
      slot: "2026-08-11T15:00:00.000Z",
    });
    const body = mockNotifyCustomerBooking.mock.calls[0]![0].body as string;
    expect(body).not.toMatch(/\d{4}-\d{2}-\d{2}T/);
  });

  it("skips customer SMS when the move is not same-day", async () => {
    await getHandler()({
      event: {
        data: {
          ...BASE_EVENT,
          previousScheduledAt: "2026-08-10T13:00:00.000Z",
        },
      },
      step: makeStep(),
    });

    expect(mockNotifyScheduleChange).toHaveBeenCalledTimes(1);
    expect(mockNotifyCustomerBooking).not.toHaveBeenCalled();
  });

  it("still notifies provider/crew when customer phone is missing", async () => {
    mockQueryRaw.mockResolvedValueOnce([{ phone: null }]);

    const result = await getHandler()({
      event: { data: BASE_EVENT },
      step: makeStep(),
    });

    expect(mockNotifyScheduleChange).toHaveBeenCalledTimes(1);
    expect(mockNotifyCustomerBooking).not.toHaveBeenCalled();
    expect(result).toEqual(
      expect.objectContaining({
        notifyResult: { ok: true },
        customerSms: { skipped: "no_customer_phone" },
      }),
    );
  });
});
