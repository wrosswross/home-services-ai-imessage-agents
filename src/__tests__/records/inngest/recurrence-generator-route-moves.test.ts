import { beforeEach, describe, expect, it, vi } from "vitest";

const findMany = vi.fn();
const bookingCreate = vi.fn();
const createInitialJobDay = vi.fn();

vi.mock("@/records/lib/prisma", () => ({
  prisma: {
    recurrenceRule: { findMany: (...a: unknown[]) => findMany(...a) },
    $transaction: async (fn: (tx: unknown) => Promise<unknown>) =>
      fn({
        booking: { create: (...a: unknown[]) => bookingCreate(...a) },
        jobDay: { findFirst: vi.fn(async () => null) },
      }),
  },
}));
vi.mock("@/records/inngest/client", () => ({
  inngest: { send: vi.fn(), createFunction: vi.fn(() => ({})) },
}));
vi.mock("@/records/lib/jobs/job-days", () => ({
  createInitialJobDay: (...a: unknown[]) => createInitialJobDay(...a),
}));

const base = {
  providerProfileId: "pp1",
  serviceOfferingId: "so1",
  providerServiceId: null,
  estimatedDurationMin: 45,
  addressLine1: "1 Main",
  addressLine2: null,
  city: "Brookhaven",
  state: "GA",
  zip: "30319",
  latitude: 33.86,
  longitude: -84.33,
  customerNotes: null,
  quotedAmountCents: 6500,
  totalChargedCents: null,
  conversationId: null,
  customerName: "Ruth Adams",
  customerPhone: null,
  customerEmail: null,
  source: "manual",
  importBatchId: null,
};

// Weekly Wednesdays at 9:00 (stored wall clock).
function rule(
  bookings: Array<{ id: string; scheduledAt: string; routeSlotAt: string | null; status?: string }>,
  agreement: Record<string, unknown> | null = null,
) {
  return {
    id: "rule-1",
    frequency: "weekly",
    interval: 1,
    endDate: null,
    providerProfile: { timezone: "UTC" },
    serviceAgreement: agreement
      ? {
          id: "sa1",
          status: "active",
          seasonStartMonth: null,
          seasonEndMonth: null,
          renewedThroughSeason: null,
          routeDayOffset: null,
          addressLine1: null,
          addressLine2: null,
          city: null,
          state: null,
          zip: null,
          latitude: null,
          longitude: null,
          recurringPriceCents: 6500,
          durationMin: 45,
          providerServiceId: null,
          conversationId: null,
          ...agreement,
        }
      : null,
    bookings: bookings.map((b) => ({
      ...base,
      status: "accepted",
      ...b,
      scheduledAt: new Date(b.scheduledAt),
      routeSlotAt: b.routeSlotAt ? new Date(b.routeSlotAt) : null,
    })),
  };
}

type Made = { scheduledAt: Date; routeSlotAt?: Date };
const made = () => bookingCreate.mock.calls.map((c) => c[0].data as Made);

describe("recurrence generator and route moves", () => {
  beforeEach(() => {
    findMany.mockReset();
    bookingCreate.mockReset().mockResolvedValue({ id: "new", estimatedDurationMin: 45 });
    createInitialJobDay.mockReset();
  });

  // The route moved Mar 3 and Mar 10 to Monday and stored the plan's offset.
  const moved = [
    { id: "a", scheduledAt: "2027-02-24T09:00:00Z", routeSlotAt: null, status: "completed" },
    { id: "b", scheduledAt: "2027-03-01T09:00:00Z", routeSlotAt: "2027-03-03T09:00:00Z" },
    { id: "c", scheduledAt: "2027-03-08T09:00:00Z", routeSlotAt: "2027-03-10T09:00:00Z" },
  ];

  it("puts new visits on the plan's moved day and never remakes a moved slot", async () => {
    findMany.mockResolvedValueOnce([rule(moved, { routeDayOffset: -2 })]);
    const { generateRecurringBookings } = await import("@/records/inngest/functions/recurrence-generator");
    await generateRecurringBookings(new Date("2027-02-28T12:00:00Z"));

    const slots = made().map((d) => d.routeSlotAt?.toISOString());
    expect(slots).not.toContain("2027-03-03T09:00:00.000Z");
    expect(slots).not.toContain("2027-03-10T09:00:00.000Z");
    expect(made()[0]!.scheduledAt.toISOString()).toBe("2027-03-15T09:00:00.000Z"); // Monday
    expect(made()[0]!.routeSlotAt!.toISOString()).toBe("2027-03-17T09:00:00.000Z");
    expect(made().every((d) => d.scheduledAt.getUTCDay() === 1)).toBe(true);
    expect(createInitialJobDay.mock.calls[0]![1].startsAt.toISOString()).toBe(
      "2027-03-15T09:00:00.000Z",
    );
  });

  it("never makes a second visit where a moved plan's day meets one already there", async () => {
    // Offset -2; the owner already put a visit on Monday Mar 15 by hand. The
    // Mar 17 slot shifted to Mar 15 would double it, so no visit is made there.
    findMany.mockResolvedValueOnce([
      rule([...moved, { id: "hand", scheduledAt: "2027-03-15T09:00:00Z", routeSlotAt: null }], {
        routeDayOffset: -2,
      }),
    ]);
    const { generateRecurringBookings } = await import("@/records/inngest/functions/recurrence-generator");
    await generateRecurringBookings(new Date("2027-02-28T12:00:00Z"));
    const times = made().map((d) => d.scheduledAt.toISOString());
    expect(times).not.toContain("2027-03-15T09:00:00.000Z");
    expect(times).toContain("2027-03-22T09:00:00.000Z");
  });

  it("does not copy a one-week hand move forward", async () => {
    findMany.mockResolvedValueOnce([rule(moved, {})]);
    const { generateRecurringBookings } = await import("@/records/inngest/functions/recurrence-generator");
    await generateRecurringBookings(new Date("2027-02-28T12:00:00Z"));
    expect(made().length).toBeGreaterThan(0);
    expect(
      made().every((d) => d.scheduledAt.getUTCDay() === 3 && d.routeSlotAt === undefined),
    ).toBe(true);
  });

  it("keeps a visit whose slot is in season even when the moved day is not", async () => {
    // Season Mar to Nov, renewed through 2027. A Mar 2 slot moved two days
    // earlier lands in February; the slot decides, so the visit is kept.
    findMany.mockResolvedValueOnce([
      rule(
        [{ id: "a", scheduledAt: "2027-02-23T09:00:00Z", routeSlotAt: null, status: "completed" }],
        {
          routeDayOffset: -2,
          seasonStartMonth: 3,
          seasonEndMonth: 11,
          renewedThroughSeason: 2027,
        },
      ),
    ]);
    const { generateRecurringBookings, routeShiftedVisitAt } =
      await import("@/records/inngest/functions/recurrence-generator");
    await generateRecurringBookings(new Date("2027-02-24T12:00:00Z"));
    const times = made().map((d) => d.scheduledAt.toISOString());
    expect(times[0]).toBe("2027-02-28T09:00:00.000Z"); // slot Mar 2, in season
    expect(made()[0]!.routeSlotAt!.toISOString()).toBe("2027-03-02T09:00:00.000Z");
    expect(routeShiftedVisitAt(new Date("2027-03-02T09:00:00Z"), -2).toISOString()).toBe(
      "2027-02-28T09:00:00.000Z",
    );
  });

  it("steps from a moved first visit's slot, so the move is applied once", async () => {
    findMany.mockResolvedValueOnce([
      rule(
        [{ id: "a", scheduledAt: "2027-03-01T09:00:00Z", routeSlotAt: "2027-03-03T09:00:00Z" }],
        {
          routeDayOffset: -2,
        },
      ),
    ]);
    const { generateRecurringBookings } = await import("@/records/inngest/functions/recurrence-generator");
    await generateRecurringBookings(new Date("2027-02-28T12:00:00Z"));
    expect(made()[0]!.scheduledAt.toISOString()).toBe("2027-03-08T09:00:00.000Z");
    expect(made().every((d) => d.scheduledAt.getUTCDay() === 1)).toBe(true);
  });
});
