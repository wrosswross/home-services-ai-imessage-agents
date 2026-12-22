import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  invoices: [] as Array<{
    totalCents: number;
    tipCents: number;
    refundedCents?: number;
    paidAt: Date;
    bookingId: string | null;
    status?: string;
    paymentSource?: string;
  }>,
  completed: [] as Array<{ id: string }>,
  owed: 0,
}));

vi.mock("@/records/lib/prisma", () => ({
  prisma: {
    invoice: {
      // Behaves like the database: filters on status and the paid-date window.
      findMany: vi.fn(
        async ({ where }: { where: { status: string; paidAt: { gte: Date; lte: Date } } }) =>
          mocks.invoices.filter(
            (i) =>
              (i.status ?? "paid") === where.status &&
              i.paidAt >= where.paidAt.gte &&
              i.paidAt <= where.paidAt.lte,
          ),
      ),
      aggregate: vi.fn(async () => ({ _sum: { totalCents: mocks.owed } })),
    },
    booking: { findMany: vi.fn(async () => mocks.completed) },
  },
}));

import {
  bucketMonthly,
  bucketWeekly,
  countJobsDone,
  getRevenueSeries,
  isCollected,
  getRevenueSnapshot,
  monthToDateWindows,
  percentChange,
  revenueCents,
  startOfWeek,
} from "@/records/lib/analytics/revenue";

// Thursday Nov 26 2026, 3pm UTC.
const now = new Date("2026-11-26T15:00:00Z");
const paid = (iso: string, totalCents: number, tipCents = 0, bookingId: string | null = null) => ({
  totalCents,
  tipCents,
  paidAt: new Date(iso),
  bookingId,
});

beforeEach(() => {
  mocks.invoices = [];
  mocks.completed = [];
  mocks.owed = 0;
});

describe("shared revenue definitions", () => {
  it("counts revenue as collected: total plus tip", () => {
    expect(revenueCents([{ totalCents: 10000, tipCents: 1500 }, { totalCents: 500 }])).toBe(12000);
  });

  it("counts a job done once whether it has a booking, an invoice, or both", () => {
    expect(
      countJobsDone(
        [{ id: "b1" }, { id: "b2" }],
        [{ bookingId: "b1" }, { bookingId: null }, { bookingId: "b9" }],
      ),
    ).toBe(4);
  });

  it("never counts a booking page prepayment as a job by itself", () => {
    const prepaid = { sentVia: "booking_prepayment" };
    expect(
      countJobsDone(
        [{ id: "b1" }],
        [
          { bookingId: "b1", ...prepaid },
          // Prepaid in this period, done in another (or cancelled): no job here.
          { bookingId: "b2", ...prepaid },
          { bookingId: "b3", sentVia: null },
        ],
      ),
    ).toBe(2);
  });

  it("compares this month so far with the same span of last month", () => {
    const { current, prior } = monthToDateWindows(now, "UTC");
    expect(current.start.toISOString()).toBe("2026-11-01T00:00:00.000Z");
    expect(prior.start.toISOString()).toBe("2026-10-01T00:00:00.000Z");
    expect(prior.end.toISOString()).toBe("2026-10-26T15:00:00.000Z");
  });

  it("stops the prior span at the end of a shorter month", () => {
    const { prior } = monthToDateWindows(new Date("2026-03-31T12:00:00Z"), "UTC");
    expect(prior.end.toISOString()).toBe("2026-03-01T00:00:00.000Z");
  });

  it("gives a whole percent, or null with nothing to compare", () => {
    expect(percentChange(6420, 5440)).toBe(18);
    expect(percentChange(800, 1000)).toBe(-20);
    expect(percentChange(500, 0)).toBeNull();
  });

  it("buckets weeks from Monday, oldest first, this week last", () => {
    expect(startOfWeek(now, "UTC").toISOString()).toBe("2026-11-23T00:00:00.000Z");
    const weeks = bucketWeekly(
      [
        paid("2026-11-23T01:00:00Z", 100),
        paid("2026-11-22T23:00:00Z", 200),
        paid("2026-09-01T00:00:00Z", 999),
      ],
      8,
      now,
      "UTC",
    );
    expect(weeks).toHaveLength(8);
    expect(weeks[0]!.start).toBe("2026-10-05");
    expect(weeks[7]).toEqual({ start: "2026-11-23", cents: 100 });
    expect(weeks[6]).toEqual({ start: "2026-11-16", cents: 200 });
    expect(weeks.reduce((s, w) => s + w.cents, 0)).toBe(300);
  });

  it("buckets calendar months", () => {
    const months = bucketMonthly(
      [paid("2026-11-02T00:00:00Z", 100, 5), paid("2026-01-31T00:00:00Z", 7)],
      12,
      now,
      "UTC",
    );
    expect(months[0]).toEqual({ start: "2025-12-01", cents: 0 });
    expect(months[1]).toEqual({ start: "2026-01-01", cents: 7 });
    expect(months[11]).toEqual({ start: "2026-11-01", cents: 105 });
  });
});

describe("refunds net out of Collected (VLG-0039, Nov 29)", () => {
  it("a $1 invoice paid then refunded $1 counts as $0 collected", async () => {
    mocks.invoices = [{ ...paid("2026-11-26T14:00:00Z", 100), refundedCents: 100 }];
    expect(revenueCents(mocks.invoices)).toBe(0);
    const snap = await getRevenueSnapshot("pp-1", "UTC", now);
    expect(snap.monthToDate.revenueCents).toBe(0);
    expect(snap.weekly[7]).toEqual({ start: "2026-11-23", cents: 0 });
  });

  it("a partial refund nets only what went back", () => {
    expect(revenueCents([{ totalCents: 10000, tipCents: 1000, refundedCents: 2500 }])).toBe(8500);
  });
});

describe("getRevenueSnapshot (chat) and Analytics agree", () => {
  it("returns month to date, the same span last month, 8 weeks, owed and jobs done", async () => {
    mocks.invoices = [
      paid("2026-11-03T12:00:00Z", 300000, 20000, "b1"),
      paid("2026-11-20T12:00:00Z", 322000),
      paid("2026-10-10T12:00:00Z", 544000),
      paid("2026-10-28T12:00:00Z", 99900), // after Oct 26 3pm: not in the prior span
    ];
    mocks.completed = [{ id: "b1" }, { id: "b2" }];
    mocks.owed = 124000;

    const snap = await getRevenueSnapshot("pp-1", "UTC", now);
    expect(snap.monthToDate).toEqual({ start: "2026-11-01", revenueCents: 642000, jobsDone: 3 });
    expect(snap.priorMonthToDate).toEqual({ start: "2026-10-01", revenueCents: 544000 });
    expect(snap.changePercent).toBe(18);
    expect(snap.owedCents).toBe(124000);
    expect(snap.weekly).toHaveLength(8);

    // Analytics "This month" sums the same paid invoices with the same helper.
    const analyticsThisMonth = revenueCents(
      mocks.invoices.filter((i) => i.paidAt >= new Date("2026-11-01T00:00:00Z")),
    );
    expect(snap.monthToDate.revenueCents).toBe(analyticsThisMonth);
    // The trend's weeks inside November add up to no more than month to date.
    expect(snap.weekly.reduce((s, w) => s + w.cents, 0)).toBeGreaterThanOrEqual(
      snap.monthToDate.revenueCents,
    );
  });

  it("builds 12 weekly bars with the total vs the prior 12 weeks", async () => {
    mocks.invoices = [paid("2026-11-24T12:00:00Z", 1000), paid("2026-08-20T12:00:00Z", 500)];
    const series = await getRevenueSeries("pp-1", "12w", "UTC", now);
    expect(series.buckets).toHaveLength(12);
    expect(series.totalCents).toBe(1000);
    expect(series.priorTotalCents).toBe(500);
    expect(series.changePercent).toBe(100);
  });

  it("builds 12 monthly bars", async () => {
    const series = await getRevenueSeries("pp-1", "months", "UTC", now);
    expect(series.unit).toBe("month");
    expect(series.buckets).toHaveLength(12);
    expect(series.changePercent).toBeNull();
  });
});

describe("windows in the provider's time zone", () => {
  it("starts the month at local midnight, not UTC", () => {
    const { current, prior } = monthToDateWindows(now, "America/New_York");
    expect(current.start.toISOString()).toBe("2026-11-01T04:00:00.000Z");
    expect(current.key).toBe("2026-11-01");
    expect(prior.start.toISOString()).toBe("2026-10-01T04:00:00.000Z");
  });

  it("counts a payment at 10pm on Oct 31 in New York as October", async () => {
    mocks.invoices = [paid("2026-11-01T02:00:00Z", 5000)];
    const ny = await getRevenueSnapshot("pp-1", "America/New_York", now);
    expect(ny.monthToDate.revenueCents).toBe(0);
    const utc = await getRevenueSnapshot("pp-1", "UTC", now);
    expect(utc.monthToDate.revenueCents).toBe(5000);
  });

  it("puts Monday 12:30am local in that week, not the one before", () => {
    const weeks = bucketWeekly([paid("2026-11-23T05:30:00Z", 700)], 2, now, "America/New_York");
    expect(weeks[1]).toEqual({ start: "2026-11-23", cents: 700 });
  });
});

describe("collected money", () => {
  const at = new Date("2026-11-10T15:00:00Z");

  it("counts card, manual and sent-receipt payments, not an unsent receipt draft", () => {
    expect(isCollected({ status: "paid", paidAt: at })).toBe(true); // Stripe or marked paid
    expect(isCollected({ status: "draft", paidAt: at })).toBe(false); // receipt not sent yet
    expect(isCollected({ status: "sent", paidAt: null })).toBe(false);
    expect(isCollected({ status: "paid", paidAt: null })).toBe(false);
  });

  it("adds each payment once, whatever way it arrived", async () => {
    mocks.invoices = [
      { ...paid("2026-11-03T12:00:00Z", 10000), status: "paid", paymentSource: "stripe" },
      { ...paid("2026-11-04T12:00:00Z", 20000, 1000), status: "paid", paymentSource: "other" }, // cash, marked paid
      { ...paid("2026-11-05T12:00:00Z", 30000), status: "paid", paymentSource: "unknown" }, // receipt, sent
      { ...paid("2026-11-06T12:00:00Z", 99900), status: "draft", paymentSource: "unknown" }, // receipt draft, unsent
    ];
    const snap = await getRevenueSnapshot("pp-1", "UTC", now);
    expect(snap.monthToDate.revenueCents).toBe(61000);
  });
});
