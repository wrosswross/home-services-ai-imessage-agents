import { describe, it, expect, vi, beforeEach } from "vitest";

const mockDispatchBookingCreated = vi.hoisted(() => vi.fn());
const mockDispatchSms = vi.hoisted(() => vi.fn());
const mockLogger = vi.hoisted(() => ({
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
}));

vi.mock("@/lib/calendar/booking-invite-dispatch", () => ({
  dispatchBookingCreated: mockDispatchBookingCreated,
  dispatchBookingRescheduled: vi.fn(),
  dispatchBookingCancelled: vi.fn(),
}));

vi.mock("@/lib/calendar/booking-created-confirmation-sms", () => ({
  dispatchBookingCreatedConfirmationSms: mockDispatchSms,
}));

vi.mock("@/lib/logger", () => ({
  logger: mockLogger,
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

import { bookingInviteCreated } from "@/inngest/functions/booking-calendar-invites";

function makeStep() {
  return {
    run: vi.fn(async (_name: string, fn: () => unknown) => fn()),
  };
}

function getHandler() {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return (bookingInviteCreated as any)["fn"] as (args: {
    event: { data: Record<string, unknown> };
    step: ReturnType<typeof makeStep>;
  }) => Promise<unknown>;
}

const BASE_EVENT = {
  bookingId: "booking-1",
  providerProfileId: "tenant-1",
  customerEmail: "cust@example.com",
  scheduledAt: "2026-08-11T15:00:00.000Z",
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

const EDITED = "Hi Ada, your lawn visit is Monday at 9.";

beforeEach(() => {
  vi.clearAllMocks();
  mockDispatchBookingCreated.mockResolvedValue({ status: "sent", sequence: 0 });
  mockDispatchSms.mockResolvedValue({ status: "skipped", reason: "no_override" });
});

describe("bookingInviteCreated", () => {
  it("sends the calendar invite and skips SMS on a legacy event", async () => {
    const result = await getHandler()({
      event: { data: BASE_EVENT },
      step: makeStep(),
    });

    expect(mockDispatchBookingCreated).toHaveBeenCalledWith(BASE_EVENT);
    expect(mockDispatchSms).toHaveBeenCalledWith(BASE_EVENT);
    expect(result).toEqual({
      invite: { status: "sent", sequence: 0 },
      sms: { status: "skipped", reason: "no_override" },
    });
  });

  it("passes the edited body through to the confirmation SMS path only", async () => {
    mockDispatchSms.mockResolvedValueOnce({ status: "sent" });
    const data = { ...BASE_EVENT, smsBodyOverride: EDITED };

    await getHandler()({
      event: { data },
      step: makeStep(),
    });

    expect(mockDispatchBookingCreated).toHaveBeenCalledWith(data);
    expect(mockDispatchSms).toHaveBeenCalledWith(data);
  });

  it("never logs the confirmation body", async () => {
    mockDispatchSms.mockResolvedValueOnce({ status: "sent" });
    await getHandler()({
      event: { data: { ...BASE_EVENT, smsBodyOverride: EDITED } },
      step: makeStep(),
    });

    const logged = mockLogger.info.mock.calls
      .flat()
      .map((part) => JSON.stringify(part))
      .join(" ");
    expect(logged).not.toContain(EDITED);
    expect(logged).toContain("booking-1");
  });
});
