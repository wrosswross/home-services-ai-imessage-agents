import { describe, it, expect, vi, beforeEach } from "vitest";

const mockNotifyCustomerBooking = vi.hoisted(() => vi.fn());
const mockQueryRaw = vi.hoisted(() => vi.fn());
const mockLogger = vi.hoisted(() => ({
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
}));

vi.mock("@/lib/delivery/notify-customer-booking", () => ({
  notifyCustomerBooking: mockNotifyCustomerBooking,
}));

vi.mock("@/lib/prisma", () => ({
  prisma: { $queryRaw: mockQueryRaw },
}));

vi.mock("@/lib/logger", () => ({
  logger: mockLogger,
}));

import {
  bookingCreatedSmsIdempotencyKey,
  dispatchBookingCreatedConfirmationSms,
} from "@/lib/calendar/booking-created-confirmation-sms";
import { BOOKING_SMS_OVERRIDE_MAX } from "@/lib/calendar/booking-sms-override";
import type { BookingLifecycleEventData } from "@/lib/calendar/booking-invite-dispatch";

const BASE: BookingLifecycleEventData = {
  bookingId: "11111111-1111-1111-1111-111111111111",
  providerProfileId: "22222222-2222-2222-2222-222222222222",
  customerEmail: "homeowner@example.com",
  scheduledAt: "2026-07-01T15:00:00.000Z",
  durationMin: 90,
  address: {
    line1: "123 Main St",
    line2: null,
    city: "Austin",
    state: "TX",
    zip: "78701",
  },
  service: "Lawn Care",
};

const EDITED = "Hi Ada, your lawn visit is Monday at 9.";

beforeEach(() => {
  vi.clearAllMocks();
  mockQueryRaw.mockResolvedValue([{ phone: "+15551212000" }]);
  mockNotifyCustomerBooking.mockResolvedValue({
    ok: true,
    isGroup: true,
    messageId: "msg-1",
  });
});

describe("dispatchBookingCreatedConfirmationSms", () => {
  it("skips a legacy event with no override", async () => {
    const result = await dispatchBookingCreatedConfirmationSms(BASE);
    expect(result).toEqual({ status: "skipped", reason: "no_override" });
    expect(mockNotifyCustomerBooking).not.toHaveBeenCalled();
    expect(mockQueryRaw).not.toHaveBeenCalled();
  });

  it("sends the edited body exactly to the tenant-owned booking phone", async () => {
    const result = await dispatchBookingCreatedConfirmationSms({
      ...BASE,
      smsBodyOverride: `  ${EDITED}  `,
    });

    expect(result).toEqual({ status: "sent" });
    expect(mockNotifyCustomerBooking).toHaveBeenCalledTimes(1);
    expect(mockNotifyCustomerBooking).toHaveBeenCalledWith({
      tenantId: BASE.providerProfileId,
      phoneE164: "+15551212000",
      body: EDITED,
      idempotencyKey: bookingCreatedSmsIdempotencyKey(BASE.bookingId),
      kind: "booking_confirmed",
      bookingId: BASE.bookingId,
    });
  });

  it("loads the recipient from the booking, never from event extras", async () => {
    await dispatchBookingCreatedConfirmationSms({
      ...BASE,
      smsBodyOverride: EDITED,
      phoneE164: "+19999999999",
      tenantId: "other-tenant",
      channelEndpointId: "ep-1",
    } as BookingLifecycleEventData);

    expect(mockQueryRaw).toHaveBeenCalledTimes(1);
    expect(mockNotifyCustomerBooking).toHaveBeenCalledWith(
      expect.objectContaining({
        tenantId: BASE.providerProfileId,
        phoneE164: "+15551212000",
        body: EDITED,
      }),
    );
  });

  it("skips invalid, placeholder, and oversize overrides without sending", async () => {
    await expect(
      dispatchBookingCreatedConfirmationSms({
        ...BASE,
        smsBodyOverride: "Hi [Customer]",
      }),
    ).resolves.toEqual({ status: "skipped", reason: "placeholder" });
    await expect(
      dispatchBookingCreatedConfirmationSms({
        ...BASE,
        smsBodyOverride: "x".repeat(BOOKING_SMS_OVERRIDE_MAX + 1),
      }),
    ).resolves.toEqual({ status: "skipped", reason: "oversize" });
    await expect(
      dispatchBookingCreatedConfirmationSms({
        ...BASE,
        smsBodyOverride: "   ",
      }),
    ).resolves.toEqual({ status: "skipped", reason: "empty" });

    expect(mockNotifyCustomerBooking).not.toHaveBeenCalled();
  });

  it("lets suppression win without retrying", async () => {
    mockNotifyCustomerBooking.mockResolvedValueOnce({
      ok: false,
      reason: "sms_suppressed",
    });

    const result = await dispatchBookingCreatedConfirmationSms({
      ...BASE,
      smsBodyOverride: EDITED,
    });

    expect(result).toEqual({ status: "skipped", reason: "sms_suppressed" });
    expect(mockNotifyCustomerBooking).toHaveBeenCalledTimes(1);
  });

  it("keeps the retry identity stable for the same booking", () => {
    expect(bookingCreatedSmsIdempotencyKey(BASE.bookingId)).toBe(
      `booking-created-sms:${BASE.bookingId}`,
    );
    expect(bookingCreatedSmsIdempotencyKey(BASE.bookingId)).toBe(
      bookingCreatedSmsIdempotencyKey(BASE.bookingId),
    );
  });

  it("never logs the confirmation body", async () => {
    await dispatchBookingCreatedConfirmationSms({
      ...BASE,
      smsBodyOverride: EDITED,
    });
    mockNotifyCustomerBooking.mockResolvedValueOnce({
      ok: false,
      reason: "sms_suppressed",
    });
    await dispatchBookingCreatedConfirmationSms({
      ...BASE,
      smsBodyOverride: EDITED,
    });

    const logged = [...mockLogger.info.mock.calls, ...mockLogger.warn.mock.calls]
      .flat()
      .map((part) => JSON.stringify(part))
      .join(" ");
    expect(logged).not.toContain(EDITED);
    expect(logged).toContain(BASE.bookingId);
  });
});
