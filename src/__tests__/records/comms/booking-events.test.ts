import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import type { BookingLifecycleEventData, BookingRescheduledEventData } from "@/records/inngest/client";

const hoisted = vi.hoisted(() => ({ send: vi.fn() }));

vi.mock("@/records/inngest/client", () => ({
  inngest: { send: hoisted.send },
}));

import {
  bookingCreatedEventId,
  emitBookingCreated,
  emitBookingRescheduled,
  emitBookingCancelled,
  sendBookingCreatedChecked,
} from "@/records/lib/comms/booking-events";

const base: BookingLifecycleEventData = {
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
  days: [
    {
      jobDayId: "33333333-3333-3333-3333-333333333333",
      startsAt: "2026-07-01T15:00:00.000Z",
      durationMin: 90,
    },
    {
      jobDayId: "44444444-4444-4444-4444-444444444444",
      startsAt: "2026-07-02T15:00:00.000Z",
      durationMin: 90,
    },
  ],
};

beforeEach(() => {
  hoisted.send.mockReset();
  hoisted.send.mockResolvedValue(undefined);
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});

afterEach(() => {
  vi.mocked(console.error).mockRestore();
});

describe("booking lifecycle event emitters", () => {
  it("emitBookingCreated sends comms/booking.created with a deterministic event id", async () => {
    hoisted.send.mockResolvedValue({ ids: ["evt-1"] });
    await emitBookingCreated(base);
    expect(hoisted.send).toHaveBeenCalledTimes(1);
    expect(hoisted.send).toHaveBeenCalledWith({
      id: bookingCreatedEventId(base.bookingId),
      name: "comms/booking.created",
      data: base,
    });
  });

  it("emitBookingCancelled sends comms/booking.cancelled with the full payload", async () => {
    await emitBookingCancelled(base);
    expect(hoisted.send).toHaveBeenCalledTimes(1);
    expect(hoisted.send).toHaveBeenCalledWith({
      name: "comms/booking.cancelled",
      data: base,
    });
  });

  it("emitBookingRescheduled sends comms/booking.rescheduled carrying the prior time", async () => {
    const data: BookingRescheduledEventData = {
      ...base,
      previousScheduledAt: "2026-06-30T15:00:00.000Z",
    };
    await emitBookingRescheduled(data);
    expect(hoisted.send).toHaveBeenCalledTimes(1);
    expect(hoisted.send).toHaveBeenCalledWith({
      name: "comms/booking.rescheduled",
      data,
    });
    const arg = hoisted.send.mock.calls[0]?.[0] as {
      data: BookingRescheduledEventData;
    };
    expect(arg.data.previousScheduledAt).toBe("2026-06-30T15:00:00.000Z");
  });

  it("never throws when comms is down: a failed emit must not break the booking write", async () => {
    hoisted.send.mockRejectedValue(new Error("comms unreachable"));
    await expect(emitBookingCreated(base)).resolves.toBeUndefined();
  });

  it("reports acceptance only when Inngest returns event ids", async () => {
    hoisted.send.mockResolvedValueOnce({ ids: ["evt-1"] });
    await expect(sendBookingCreatedChecked(base)).resolves.toEqual({ accepted: true });

    hoisted.send.mockResolvedValueOnce({ ids: [] });
    await expect(sendBookingCreatedChecked(base)).resolves.toEqual({ accepted: false });

    hoisted.send.mockResolvedValueOnce(undefined);
    await expect(sendBookingCreatedChecked(base)).resolves.toEqual({ accepted: false });

    hoisted.send.mockRejectedValueOnce(new Error("comms unreachable"));
    await expect(sendBookingCreatedChecked(base)).resolves.toEqual({ accepted: false });
  });

  it("reuses the same event id for retries of the same booking", async () => {
    hoisted.send.mockResolvedValue({ ids: ["evt-1"] });
    await sendBookingCreatedChecked(base);
    await sendBookingCreatedChecked(base);
    const firstId = (hoisted.send.mock.calls[0]?.[0] as { id: string }).id;
    const secondId = (hoisted.send.mock.calls[1]?.[0] as { id: string }).id;
    expect(firstId).toBe(`booking-created:${base.bookingId}`);
    expect(secondId).toBe(firstId);
  });

  it("omits smsBodyOverride on a legacy payload", async () => {
    hoisted.send.mockResolvedValue({ ids: ["evt-1"] });
    await sendBookingCreatedChecked(base);
    const arg = hoisted.send.mock.calls[0]?.[0] as { data: BookingLifecycleEventData };
    expect(arg.data).toEqual(base);
    expect(arg.data.smsBodyOverride).toBeUndefined();
  });

  it("round-trips an edited confirmation body on the same event id", async () => {
    hoisted.send.mockResolvedValue({ ids: ["evt-1"] });
    const edited = { ...base, smsBodyOverride: "Hi Ada, see you Monday at 9." };
    await sendBookingCreatedChecked(edited);
    expect(hoisted.send).toHaveBeenCalledWith({
      id: bookingCreatedEventId(base.bookingId),
      name: "comms/booking.created",
      data: edited,
    });
    const arg = hoisted.send.mock.calls[0]?.[0] as { data: BookingLifecycleEventData; id: string };
    expect(arg.data.smsBodyOverride).toBe("Hi Ada, see you Monday at 9.");
    expect(arg.id).toBe(`booking-created:${base.bookingId}`);
  });

  it("never logs the confirmation body when emit fails", async () => {
    const errorSpy = vi.mocked(console.error);
    hoisted.send.mockRejectedValueOnce(new Error("comms unreachable"));
    await sendBookingCreatedChecked({
      ...base,
      smsBodyOverride: "SECRET-CONFIRMATION-BODY",
    });
    const logged = errorSpy.mock.calls.flat().map((part) => String(part)).join(" ");
    expect(logged).toContain(base.bookingId);
    expect(logged).not.toContain("SECRET-CONFIRMATION-BODY");
  });
});
