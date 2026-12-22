import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { availabilityFindMany, overrideFindMany, bookingFindMany, jobDayFindMany } = vi.hoisted(
  () => ({
    availabilityFindMany: vi.fn(),
    overrideFindMany: vi.fn(),
    bookingFindMany: vi.fn(),
    jobDayFindMany: vi.fn(),
  }),
);

vi.mock("@/records/lib/prisma", () => ({
  prisma: {
    availability: { findMany: availabilityFindMany },
    availabilityOverride: { findMany: overrideFindMany },
    booking: { findMany: bookingFindMany },
    jobDay: { findMany: jobDayFindMany },
  },
}));

describe("getPublicAvailability lead-time cutoff", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
    bookingFindMany.mockResolvedValue([]);
    jobDayFindMany.mockResolvedValue([]);
    overrideFindMany.mockResolvedValue([]);
    vi.useFakeTimers({ toFake: ["Date"] });
    // QA: "Today is August 10th … already being noon."
    vi.setSystemTime(new Date("2026-08-10T12:00:00.000Z"));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("marks this morning's windows isPast when now is noon (keeps them for grey-out UI)", async () => {
    // Monday 2026-08-10 = dayOfWeek 1
    availabilityFindMany.mockResolvedValueOnce([
      {
        dayOfWeek: 1,
        date: null,
        startTime: new Date("1970-01-01T09:00:00Z"),
        endTime: new Date("1970-01-01T16:00:00Z"),
        isActive: true,
      },
    ]);

    const { getPublicAvailability, parseMonth } = await import("@/records/lib/storefront/public-data");
    const parsed = parseMonth("2026-08");
    expect(parsed).not.toBeNull();

    const days = await getPublicAvailability("p1", parsed!);
    const aug10 = days.find((d) => d.date === "2026-08-10");
    expect(aug10).toBeDefined();

    expect(aug10!.slots).toEqual([
      { from: "09:00", to: "10:00", isBooked: false, isPast: true },
      { from: "10:00", to: "11:00", isBooked: false, isPast: true },
      { from: "11:00", to: "12:00", isBooked: false, isPast: true },
      // noon itself is still inside the 2h lead window (min bookable = 14:00)
      { from: "12:00", to: "13:00", isBooked: false, isPast: true },
      { from: "13:00", to: "14:00", isBooked: false, isPast: true },
      { from: "14:00", to: "15:00", isBooked: false, isPast: false },
      { from: "15:00", to: "16:00", isBooked: false, isPast: false },
    ]);
  });
});
