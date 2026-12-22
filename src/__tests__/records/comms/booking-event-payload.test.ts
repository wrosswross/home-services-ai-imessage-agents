import { beforeEach, describe, expect, it, vi } from "vitest";

const bookingFindUnique = vi.fn();
const jobDayFindMany = vi.fn();
const emitBookingRescheduled = vi.fn();

vi.mock("@/records/lib/prisma", () => ({
  prisma: {
    booking: { findUnique: (...a: unknown[]) => bookingFindUnique(...a) },
    jobDay: { findMany: (...a: unknown[]) => jobDayFindMany(...a) },
  },
}));

vi.mock("@/records/lib/comms/booking-events", () => ({
  emitBookingRescheduled: (...a: unknown[]) => emitBookingRescheduled(...a),
}));

const { emitBookingDaysChanged, loadBookingEventBase, loadBookingEventDays } =
  await import("@/records/lib/comms/booking-event-payload");

function bookingRow(overrides: Record<string, unknown> = {}) {
  return {
    scheduledAt: new Date("2026-07-01T15:00:00.000Z"),
    estimatedDurationMin: 90,
    addressLine1: "123 Main St",
    addressLine2: null,
    city: "Austin",
    state: "TX",
    zip: "78701",
    providerService: { name: "Lawn Care" },
    serviceOffering: null,
    customerEmail: null,
    customer: null,
    quote: { customerEmail: "homeowner@example.com" },
    customerProfile: null,
    ...overrides,
  };
}

beforeEach(() => {
  [bookingFindUnique, jobDayFindMany, emitBookingRescheduled].forEach((m) => m.mockReset());
});

describe("loadBookingEventDays", () => {
  it("returns one entry per JobDay, earliest first", async () => {
    jobDayFindMany.mockResolvedValueOnce([
      {
        id: "jd1",
        startsAt: new Date("2026-07-01T15:00:00.000Z"),
        estimatedDurationMin: 90,
      },
      {
        id: "jd2",
        startsAt: new Date("2026-07-02T15:00:00.000Z"),
        estimatedDurationMin: null,
      },
    ]);

    const days = await loadBookingEventDays("b1", {
      startsAt: new Date("2026-07-01T15:00:00.000Z"),
      durationMin: 60,
    });

    expect(days).toEqual([
      { jobDayId: "jd1", startsAt: "2026-07-01T15:00:00.000Z", durationMin: 90 },
      // A day with no duration of its own inherits the booking's.
      { jobDayId: "jd2", startsAt: "2026-07-02T15:00:00.000Z", durationMin: 60 },
    ]);
  });

  it("synthesizes a single day for a legacy booking with no JobDay rows", async () => {
    jobDayFindMany.mockResolvedValueOnce([]);

    const days = await loadBookingEventDays("b1", {
      startsAt: new Date("2026-07-01T15:00:00.000Z"),
      durationMin: 60,
    });

    expect(days).toEqual([
      { jobDayId: null, startsAt: "2026-07-01T15:00:00.000Z", durationMin: 60 },
    ]);
  });
});

describe("loadBookingEventBase", () => {
  it("uses booking contact before CRM, quote, and account fallbacks", async () => {
    bookingFindUnique.mockResolvedValueOnce(
      bookingRow({
        customerEmail: "booking@example.com",
        customer: { email: "crm@example.com" },
        customerProfile: { user: { email: "account@example.com" } },
      }),
    );
    jobDayFindMany.mockResolvedValueOnce([]);

    const base = await loadBookingEventBase("b1");

    expect(base?.customerEmail).toBe("booking@example.com");
  });

  it("carries every day and points the legacy pair at the first one", async () => {
    bookingFindUnique.mockResolvedValueOnce(bookingRow());
    jobDayFindMany.mockResolvedValueOnce([
      {
        id: "jd1",
        startsAt: new Date("2026-06-30T13:00:00.000Z"),
        estimatedDurationMin: 45,
      },
      {
        id: "jd2",
        startsAt: new Date("2026-07-01T15:00:00.000Z"),
        estimatedDurationMin: 90,
      },
    ]);

    const base = await loadBookingEventBase("b1");

    expect(base?.days).toHaveLength(2);
    // The booking's denormalized scheduledAt can lag the real first day.
    expect(base?.scheduledAt.toISOString()).toBe("2026-06-30T13:00:00.000Z");
    expect(base?.durationMin).toBe(45);
    expect(base?.customerEmail).toBe("homeowner@example.com");
    expect(base?.service).toBe("Lawn Care");
  });

  it("returns null for a booking that no longer exists", async () => {
    bookingFindUnique.mockResolvedValueOnce(null);
    expect(await loadBookingEventBase("gone")).toBeNull();
    expect(jobDayFindMany).not.toHaveBeenCalled();
  });
});

describe("emitBookingDaysChanged", () => {
  it("reissues the invite with the full day list after a day is added", async () => {
    bookingFindUnique.mockResolvedValueOnce(bookingRow());
    jobDayFindMany.mockResolvedValueOnce([
      {
        id: "jd1",
        startsAt: new Date("2026-07-01T15:00:00.000Z"),
        estimatedDurationMin: 90,
      },
      {
        id: "jd2",
        startsAt: new Date("2026-07-02T15:00:00.000Z"),
        estimatedDurationMin: 90,
      },
    ]);

    await emitBookingDaysChanged("b1", "p1", new Date("2026-07-01T15:00:00.000Z"));

    expect(emitBookingRescheduled).toHaveBeenCalledWith(
      expect.objectContaining({
        bookingId: "b1",
        providerProfileId: "p1",
        previousScheduledAt: "2026-07-01T15:00:00.000Z",
        days: [
          { jobDayId: "jd1", startsAt: "2026-07-01T15:00:00.000Z", durationMin: 90 },
          { jobDayId: "jd2", startsAt: "2026-07-02T15:00:00.000Z", durationMin: 90 },
        ],
      }),
    );
  });

  it("stays quiet when the booking is gone", async () => {
    bookingFindUnique.mockResolvedValueOnce(null);
    await emitBookingDaysChanged("gone", "p1");
    expect(emitBookingRescheduled).not.toHaveBeenCalled();
  });
});
