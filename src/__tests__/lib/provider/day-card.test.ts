import { beforeEach, describe, expect, it, vi } from "vitest";

const queryRaw = vi.hoisted(() => vi.fn());
vi.mock("@/lib/prisma", () => ({ prisma: { $queryRaw: queryRaw } }));

import { buildDayCard, loadBookingPayStates } from "@/lib/provider/day-card";
import type { BookingRow } from "@/lib/provider/provider-data";

const booking = (over: Partial<BookingRow> & { id: string; scheduledAt: Date }): BookingRow => ({
  status: "accepted",
  estimatedDurationMin: 60,
  customerFirstName: "Customer",
  customerLastName: null,
  customerPhone: null,
  addressLine1: "1 Main St",
  city: "Roswell",
  state: "GA",
  zip: "30075",
  quotedAmountCents: null,
  serviceCategoryName: null,
  ...over,
});

// Wall-clock digits: 8:00 AM on Thursday Nov 26 (provider's clock).
const at = (h: number, m = 0) => new Date(Date.UTC(2026, 10, 26, h, m));
const wallNow = at(9, 15);

const sample = [
  booking({ id: "b3", scheduledAt: at(13), customerFirstName: "Dana", customerLastName: "Whitfield", serviceCategoryName: "Driveway wash", addressLine1: "9 Pine Ct", quotedAmountCents: 15000 }),
  booking({ id: "b1", scheduledAt: at(8), status: "completed", customerFirstName: "Marcus", customerLastName: "Lee", serviceCategoryName: "Mow and edge", addressLine1: "412 Oak St", quotedAmountCents: 8500 }),
  booking({ id: "b2", scheduledAt: at(10, 30), customerFirstName: "Ortiz", customerLastName: "family", serviceCategoryName: "House wash", addressLine1: "88 Birch Ln", quotedAmountCents: 28000 }),
];

describe("buildDayCard (3A)", () => {
  it("orders stops, converts wall clock to real instants, and marks the next stop", () => {
    const card = buildDayCard({ bookings: sample, paidBookingIds: new Set(["b1"]), wallNow, timezone: "America/New_York" });
    expect(card).toMatchObject({
      v: 1,
      kind: "day",
      dateKey: "2026-11-26",
      dateLabel: "Thursday",
      timeZone: "America/New_York",
      totalCents: 51500,
      open: { screen: "calendar" },
      quickReply: { label: "What about tomorrow?" },
    });
    expect(card?.stops.map((s) => s.title)).toEqual(["Marcus Lee", "Ortiz family", "Dana Whitfield"]);
    // 8:00 AM Eastern in November is 13:00Z.
    expect(card?.stops[0]?.startsAt).toBe("2026-11-26T13:00:00.000Z");
    expect(card?.stops[0]).toMatchObject({ status: "Done, paid", statusTone: "positive", service: "Mow and edge", addressLine: "412 Oak St" });
    expect(card?.stops[1]).toMatchObject({
      status: "Up next",
      statusTone: "strong",
      next: true,
      directionsAddress: "88 Birch Ln, Roswell, GA 30075",
      ref: { entity: "job", id: "b2" },
    });
    expect(card?.stops[2]?.status).toBeUndefined();
    expect(card?.stops[2]?.next).toBeUndefined();
    expect(card?.stops[2]?.directionsAddress).toBeUndefined();
  });

  it("says Done without paid, and has no next stop when every job is finished", () => {
    const card = buildDayCard({
      bookings: [booking({ id: "x", scheduledAt: at(8), status: "completed" })],
      paidBookingIds: new Set(),
      wallNow,
      timezone: "America/Los_Angeles",
    });
    expect(card?.stops[0]).toMatchObject({ status: "Done" });
    expect(card?.stops.some((s) => s.next)).toBe(false);
    expect(card?.stops[0]?.startsAt).toBe("2026-11-26T16:00:00.000Z");
  });

  it("is a valid empty day with no total", () => {
    const card = buildDayCard({ bookings: [], paidBookingIds: new Set(), wallNow, timezone: "America/New_York" });
    expect(card?.stops).toEqual([]);
    expect(card?.totalCents).toBeUndefined();
  });

  it("writes the day in Spanish", () => {
    const card = buildDayCard({
      bookings: sample,
      paidBookingIds: new Set(["b1"]),
      wallNow,
      timezone: "America/New_York",
      language: "es",
    });
    expect(card?.dateLabel).toBe("Jueves");
    expect(card?.stops[0]?.status).toBe("Hecho, pagado");
    expect(card?.stops[1]?.status).toBe("Siguiente");
    expect(card?.quickReply).toEqual({ label: "¿Y mañana?", prompt: "¿Qué tengo agendado mañana?" });
  });

  it("does not call a refunded job paid (Village keeps the invoice status paid)", () => {
    const card = buildDayCard({
      bookings: [
        booking({ id: "r", scheduledAt: at(8), status: "completed" }),
        booking({ id: "p", scheduledAt: at(9), status: "completed" }),
        booking({ id: "k", scheduledAt: at(10), status: "completed" }),
      ],
      paidBookingIds: new Set(["k"]),
      refundedBookingIds: new Set(["r"]),
      partlyRefundedBookingIds: new Set(["p"]),
      wallNow,
      timezone: "America/New_York",
    });
    expect(card?.stops[0]).toMatchObject({ status: "Done, refunded", statusTone: "neutral" });
    expect(card?.stops[1]).toMatchObject({ status: "Done, partly refunded", statusTone: "neutral" });
    expect(card?.stops[2]).toMatchObject({ status: "Done, paid", statusTone: "positive" });
  });

  it("writes Refunded in Spanish", () => {
    const card = buildDayCard({
      bookings: [booking({ id: "r", scheduledAt: at(8), status: "completed" })],
      paidBookingIds: new Set(),
      refundedBookingIds: new Set(["r"]),
      wallNow,
      timezone: "America/New_York",
      language: "es",
    });
    expect(card?.stops[0]?.status).toBe("Hecho, reembolsado");
  });
});

describe("loadBookingPayStates", () => {
  beforeEach(() => queryRaw.mockReset());

  it("sorts paid jobs into paid, partly refunded and refunded, counting tips", async () => {
    queryRaw.mockResolvedValue([
      { booking_id: "paid", charged_cents: 10000n, refunded_cents: 0n },
      { booking_id: "part", charged_cents: 10000n, refunded_cents: 2500n },
      // A full refund that includes the tip.
      { booking_id: "full", charged_cents: 11500, refunded_cents: 11500 },
    ]);
    const states = await loadBookingPayStates("t1", ["paid", "part", "full", "none"]);
    expect([...states.paid]).toEqual(["paid"]);
    expect([...states.partlyRefunded]).toEqual(["part"]);
    expect([...states.refunded]).toEqual(["full"]);
  });

  it("skips the query with no bookings", async () => {
    const states = await loadBookingPayStates("t1", []);
    expect(states.paid.size + states.refunded.size + states.partlyRefunded.size).toBe(0);
    expect(queryRaw).not.toHaveBeenCalled();
  });
});
