// One cancel for every surface: the dashboard tells the customer, agents don't.
import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  findUnique: vi.fn(),
  update: vi.fn(),
  smsFindMany: vi.fn(),
  smsUpdate: vi.fn(),
  emit: vi.fn(),
  base: vi.fn(),
}));

vi.mock("@/records/lib/prisma", () => ({
  prisma: {
    booking: { findUnique: m.findUnique, update: m.update },
    smsMessage: { findMany: m.smsFindMany, update: m.smsUpdate },
  },
}));
vi.mock("@/records/lib/comms/booking-events", () => ({ emitBookingCancelled: m.emit }));
vi.mock("@/records/lib/comms/booking-event-payload", () => ({ loadBookingEventBase: m.base }));
vi.mock("@/records/lib/jobs/schedule-sync", () => ({ scheduleCardWhere: () => ({}) }));

import { cancelJobForProvider } from "@/records/lib/jobs/cancel-job";

const BASE = {
  customerEmail: "g@example.com",
  scheduledAt: new Date("2026-11-20T15:00:00.000Z"),
  durationMin: 60,
  address: null,
  service: "Moving help",
  days: [],
};

beforeEach(() => {
  vi.clearAllMocks();
  m.findUnique.mockResolvedValue({ id: "b1", status: "accepted", providerProfileId: "p1" });
  m.smsFindMany.mockResolvedValue([{ id: "sms1", systemPayload: { status: "accepted" } }]);
  m.base.mockResolvedValue(BASE);
});

describe("cancelJobForProvider", () => {
  it("an agent cancel tells the customer nothing but still updates the schedule card", async () => {
    const out = await cancelJobForProvider("p1", "b1", { notifyCustomer: false });
    expect(out).toEqual({ ok: true, alreadyCancelled: false, customerNotified: false });
    expect(m.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ status: "cancelled", cancelledBy: "provider" }) }),
    );
    expect(m.emit).not.toHaveBeenCalled();
    expect(m.smsUpdate).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ body: "Cancelled · Scheduled job" }) }));
  });

  it("the dashboard cancel sends the customer the cancellation", async () => {
    const out = await cancelJobForProvider("p1", "b1", { notifyCustomer: true });
    expect(out).toMatchObject({ ok: true, customerNotified: true });
    expect(m.emit).toHaveBeenCalledWith(expect.objectContaining({ bookingId: "b1", providerProfileId: "p1" }));
  });

  it("another provider's job is not found", async () => {
    m.findUnique.mockResolvedValue({ id: "b1", status: "accepted", providerProfileId: "other" });
    expect(await cancelJobForProvider("p1", "b1", { notifyCustomer: false })).toMatchObject({ ok: false, status: 404 });
    expect(m.update).not.toHaveBeenCalled();
  });

  it("an agent can't cancel a finished job; the dashboard still can", async () => {
    m.findUnique.mockResolvedValue({ id: "b1", status: "completed", providerProfileId: "p1" });
    expect(await cancelJobForProvider("p1", "b1", { notifyCustomer: false })).toMatchObject({ ok: false, status: 409 });
    expect((await cancelJobForProvider("p1", "b1", { notifyCustomer: true, allowFinished: true })).ok).toBe(true);
  });

  it("an already cancelled job is left alone", async () => {
    m.findUnique.mockResolvedValue({ id: "b1", status: "cancelled", providerProfileId: "p1" });
    expect(await cancelJobForProvider("p1", "b1", { notifyCustomer: true })).toEqual({
      ok: true,
      alreadyCancelled: true,
      customerNotified: false,
    });
    expect(m.update).not.toHaveBeenCalled();
    expect(m.emit).not.toHaveBeenCalled();
  });
});
