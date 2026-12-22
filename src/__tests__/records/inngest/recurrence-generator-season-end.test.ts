import { beforeEach, describe, expect, it, vi } from "vitest";

const findMany = vi.fn();
const bookingCreate = vi.fn();
const agreementUpdate = vi.fn();
const jobDayFindFirst = vi.fn();

vi.mock("@/records/lib/prisma", () => ({
  prisma: {
    recurrenceRule: { findMany: (...a: unknown[]) => findMany(...a) },
    serviceAgreement: { update: (...a: unknown[]) => agreementUpdate(...a) },
    $transaction: (fn: (tx: unknown) => Promise<unknown>) =>
      fn({
        booking: { create: (...a: unknown[]) => bookingCreate(...a) },
        jobDay: { findFirst: (...a: unknown[]) => jobDayFindFirst(...a) },
      }),
  },
}));
vi.mock("@/records/inngest/client", () => ({
  inngest: { send: vi.fn(), createFunction: vi.fn(() => ({})) },
}));
vi.mock("@/records/lib/jobs/job-days", () => ({ createInitialJobDay: vi.fn() }));

// Jan 25 2027, 6:00 New York: the daily run whose 40-day window first reaches
// the Mondays of March 2027.
const RUN_AT = new Date("2027-01-25T11:00:00Z");

const anchorBooking = {
  id: "b-anchor",
  // Monday Mar 2 2026, 10:00 New York.
  scheduledAt: new Date("2026-03-02T15:00:00Z"),
  status: "completed",
  source: "manual",
  importBatchId: null,
  providerProfileId: "pp1",
  serviceOfferingId: "so1",
  providerServiceId: "ps1",
  estimatedDurationMin: 60,
  addressLine1: "1 Main St",
  addressLine2: null,
  city: "Roswell",
  state: "GA",
  zip: "30075",
  latitude: 34,
  longitude: -84,
  customerNotes: null,
  quotedAmountCents: 5000,
  totalChargedCents: 5000,
  conversationId: null,
  customerName: "Pat",
  customerPhone: "+14045550100",
  customerEmail: null,
};

function ruleWith(agreement: {
  seasonStartMonth: number | null;
  seasonEndMonth: number | null;
  renewedThroughSeason: number | null;
}) {
  return {
    id: "rule-1",
    frequency: "weekly",
    interval: 1,
    endDate: null,
    providerProfile: { timezone: "America/New_York" },
    serviceAgreement: {
      id: "sa-1",
      status: "active",
      addressLine1: null,
      addressLine2: null,
      city: null,
      state: null,
      zip: null,
      latitude: null,
      longitude: null,
      recurringPriceCents: 4500,
      durationMin: 60,
      providerServiceId: "ps1",
      conversationId: null,
      ...agreement,
    },
    bookings: [anchorBooking],
  };
}

async function run() {
  const { generateRecurringBookings } = await import("@/records/inngest/functions/recurrence-generator");
  return generateRecurringBookings(RUN_AT);
}

beforeEach(() => {
  vi.clearAllMocks();
  bookingCreate.mockImplementation(async ({ data }: { data: { scheduledAt: Date } }) => ({
    id: `b-${data.scheduledAt.toISOString()}`,
    estimatedDurationMin: 60,
  }));
  jobDayFindFirst.mockResolvedValue(null);
});

describe("generateRecurringBookings at season end", () => {
  it("reads the good-through season for every agreement", async () => {
    findMany.mockResolvedValueOnce([]);
    await run();
    const select = findMany.mock.calls.at(-1)![0].select;
    expect(select.serviceAgreement.select.renewedThroughSeason).toBe(true);
  });

  it("does not restart a Mar to Nov plan next season without a renewal", async () => {
    findMany.mockResolvedValueOnce([
      ruleWith({ seasonStartMonth: 3, seasonEndMonth: 11, renewedThroughSeason: 2026 }),
    ]);
    const result = await run();
    expect(result.bookingsCreated).toBe(0);
    expect(bookingCreate).not.toHaveBeenCalled();
  });

  it("falls back to the first visit's season when the marker is missing", async () => {
    findMany.mockResolvedValueOnce([
      ruleWith({ seasonStartMonth: 3, seasonEndMonth: 11, renewedThroughSeason: null }),
    ]);
    const result = await run();
    expect(result.bookingsCreated).toBe(0);
  });

  it("generates next season's visits at the plan price once renewed", async () => {
    findMany.mockResolvedValueOnce([
      ruleWith({ seasonStartMonth: 3, seasonEndMonth: 11, renewedThroughSeason: 2027 }),
    ]);
    const result = await run();
    expect(result.bookingsCreated).toBe(1);
    const data = bookingCreate.mock.calls[0]![0].data;
    expect(data.scheduledAt.toISOString()).toBe("2027-03-01T15:00:00.000Z");
    expect(data.quotedAmountCents).toBe(4500);
    expect(data.serviceAgreementId).toBe("sa-1");
  });

  it("keeps a year-round plan generating exactly as before", async () => {
    findMany.mockResolvedValueOnce([
      ruleWith({ seasonStartMonth: null, seasonEndMonth: null, renewedThroughSeason: null }),
    ]);
    const result = await run();
    // Weekly Mondays from Jan 25 to Mar 6 2027.
    expect(result.bookingsCreated).toBe(6);
  });

  it("prices each visit at the price in effect on its date after a renewal", async () => {
    findMany.mockResolvedValueOnce([
      ruleWith({
        seasonStartMonth: 3,
        seasonEndMonth: 11,
        renewedThroughSeason: 2027,
        // @ts-expect-error extra field on the agreement snapshot
        prices: [{ priceCents: 4700, effectiveFrom: new Date("2027-03-01T15:00:00Z") }],
      }),
    ]);
    const result = await run();
    expect(result.bookingsCreated).toBe(1);
    expect(bookingCreate.mock.calls[0]![0].data.quotedAmountCents).toBe(4700);
    // Jan 25: the new price hasn't started, so the plan's own price stays.
    expect(agreementUpdate).not.toHaveBeenCalled();
  });

  it("moves the plan's own price once the renewal price has started", async () => {
    findMany.mockResolvedValueOnce([
      ruleWith({
        seasonStartMonth: 3,
        seasonEndMonth: 11,
        renewedThroughSeason: 2027,
        // @ts-expect-error extra field on the agreement snapshot
        prices: [{ priceCents: 4700, effectiveFrom: new Date("2027-01-04T15:00:00Z") }],
      }),
    ]);
    await run();
    expect(agreementUpdate).toHaveBeenCalledWith({
      where: { id: "sa-1" },
      data: { recurringPriceCents: 4700 },
    });
  });
});
