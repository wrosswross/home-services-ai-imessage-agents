// One definition of the revenue numbers, shared by Analytics, Money, the Ask
// Vinny metric card (through /api/internal/comms/revenue-summary) and the
// "Revenue over time" chart, so every screen shows the same figure.
//
// - Revenue is money collected, on the day it was paid, total plus tip
//   (see COLLECTED_INVOICE_STATUS below for exactly what counts).
// - Jobs done counts completed bookings plus paid invoices whose booking is
//   not among them (an invoice-only job still counts once).
// - Owed is every sent, viewed or overdue invoice, whenever it was sent.
//
// Calendar math is in the provider's time zone, like Money's "Paid this
// month": a month starts on the 1st at midnight where the owner works. Weeks
// start on Monday. Bucket keys are local dates (YYYY-MM-DD).

import type { Prisma } from "@/records/db/client";

import { COMPLETED_BOOKING_STATUSES } from "@/records/lib/inbox/job-state";
import { isPrepaymentInvoice, PREPAYMENT_SENT_VIA } from "@/records/lib/invoices/prepayment-marker";
import { prisma } from "@/records/lib/prisma";
import { invoiceCollectedCents } from "@/records/lib/invoices/tip";
import {
  fromZonedParts,
  getZonedParts,
  resolveProviderTimeZone,
} from "@/records/lib/service-agreements/timezone";

export const OWED_INVOICE_STATUSES = ["sent", "viewed", "overdue"] as const;

/**
 * Collected money: an invoice counts once, on its paid date,
 * when its status is `paid`. Every way money arrives lands there:
 *  - paid by card through Village (paymentSource "stripe");
 *  - cash, Venmo or a check the owner marked paid (paymentSource "other"),
 *    from the dashboard, Money or Vinny's record_payment;
 *  - a receipt for money taken in person: the draft carries paidAt and turns
 *    `paid` when the receipt is sent.
 * A receipt draft that has not been sent (status draft, paidAt set) does not
 * count yet. Each payment is one invoice row, so a card payment and a manual
 * one can never both count for the same money.
 */
export const COLLECTED_INVOICE_STATUS = "paid" as const;

/** Whether an invoice is collected money (see COLLECTED_INVOICE_STATUS). */
export function isCollected(invoice: { status: string; paidAt: Date | null }): boolean {
  return invoice.status === COLLECTED_INVOICE_STATUS && invoice.paidAt !== null;
}

export type PaidInvoiceRow = {
  totalCents: number;
  tipCents: number | null;
  /** Card refunds: net out of revenue; a full refund is not a paid invoice. */
  refundedCents?: number | null;
  paidAt: Date | null;
  bookingId?: string | null;
  /** Marks a booking page prepayment (see prepayment-marker.ts). */
  sentVia?: string | null;
};

/** Date range for a jobs-done query: from `gte`, to `lte` or (exclusive) `lt`. */
export type JobsWindow = { gte: Date; lte?: Date; lt?: Date };

/**
 * Completed bookings for jobs done, except prepaid ones (counted by
 * prepaidJobsDoneWhere instead, so neither query counts them twice).
 */
export function completedJobsWhere(providerProfileId: string, window: JobsWindow) {
  return {
    providerProfileId,
    status: "completed" as const,
    scheduledAt: window,
    invoices: { none: { sentVia: PREPAYMENT_SENT_VIA } },
  } satisfies Prisma.BookingWhereInput;
}

/**
 * Prepaid jobs done in the window: a booking with a booking page prepayment
 * counts once, through the booking, when the work was done (completedAt, or
 * the visit date when that is missing), never on the payment date.
 */
export function prepaidJobsDoneWhere(providerProfileId: string, window: JobsWindow) {
  return {
    providerProfileId,
    status: { in: [...COMPLETED_BOOKING_STATUSES] },
    invoices: { some: { sentVia: PREPAYMENT_SENT_VIA } },
    OR: [{ completedAt: window }, { completedAt: null, scheduledAt: window }],
  } satisfies Prisma.BookingWhereInput;
}

/**
 * Both kinds of done bookings for a window, each id once, with the day the
 * job counts on (the visit date; a prepaid job's completion date).
 */
export async function loadJobsDoneBookings(
  providerProfileId: string,
  window: JobsWindow,
): Promise<Array<{ id: string; doneAt: Date }>> {
  const select = { id: true, scheduledAt: true, completedAt: true } as const;
  const [completed, prepaid] = await Promise.all([
    prisma.booking.findMany({ where: completedJobsWhere(providerProfileId, window), select }),
    prisma.booking.findMany({ where: prepaidJobsDoneWhere(providerProfileId, window), select }),
  ]);
  const rows = new Map<string, { id: string; doneAt: Date }>();
  for (const b of completed) rows.set(b.id, { id: b.id, doneAt: b.scheduledAt });
  for (const b of prepaid) {
    if (!rows.has(b.id)) rows.set(b.id, { id: b.id, doneAt: b.completedAt ?? b.scheduledAt });
  }
  return [...rows.values()];
}

export type RevenueBucket = {
  /** First day of the bucket, YYYY-MM-DD (UTC). */
  start: string;
  cents: number;
};

/** Revenue for a set of paid invoices, net of refunds. */
export function revenueCents(
  invoices: ReadonlyArray<{
    totalCents: number;
    tipCents?: number | null;
    refundedCents?: number | null;
  }>,
): number {
  return invoices.reduce((sum, inv) => sum + invoiceCollectedCents(inv), 0);
}

/**
 * Completed bookings plus paid invoices not already represented by those
 * bookings. A booking page prepayment never counts as a job by itself: its
 * job counts through the booking (prepaidJobsDoneWhere), so a job prepaid in
 * one period and done in the next counts once, and a cancelled one not at all.
 */
export function countJobsDone(
  completedBookings: ReadonlyArray<{ id: string }>,
  paidInvoices: ReadonlyArray<{ bookingId?: string | null; sentVia?: string | null }>,
): number {
  const bookingIds = new Set(completedBookings.map((b) => b.id));
  let invoiceOnly = 0;
  for (const inv of paidInvoices) {
    if (inv.bookingId != null && bookingIds.has(inv.bookingId)) continue;
    if (isPrepaymentInvoice(inv)) continue;
    invoiceOnly += 1;
  }
  return completedBookings.length + invoiceOnly;
}

/** Change from prior to current as a whole percent; null when there is nothing to compare. */
export function percentChange(current: number, prior: number): number | null {
  if (prior <= 0) return null;
  return Math.round(((current - prior) / prior) * 100);
}

/** A local calendar date: year, month (1-12), day. */
type LocalDate = { year: number; month: number; day: number };

const localDateOf = (d: Date, tz: string): LocalDate => {
  const p = getZonedParts(d, tz);
  return { year: p.year, month: p.month, day: p.day };
};

/** Normalize day/month overflow ("Nov 0" is Oct 31) through UTC date math. */
const normalize = (year: number, month: number, day: number): LocalDate => {
  const d = new Date(Date.UTC(year, month - 1, day));
  return { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate() };
};

const keyOf = (d: LocalDate): string =>
  `${d.year}-${String(d.month).padStart(2, "0")}-${String(d.day).padStart(2, "0")}`;

/** Midnight of a local date, as an instant. */
const midnight = (d: LocalDate, tz: string): Date =>
  fromZonedParts({ ...d, hour: 0, minute: 0, second: 0 }, tz);

/** The 1st of the month holding `now`, shifted by `monthsBack`. */
const monthStartDate = (now: Date, tz: string, monthsBack = 0): LocalDate => {
  const today = localDateOf(now, tz);
  return normalize(today.year, today.month - monthsBack, 1);
};

/** Monday of the week holding `now`, shifted by `weeksBack`. */
const weekStartDate = (now: Date, tz: string, weeksBack = 0): LocalDate => {
  const today = localDateOf(now, tz);
  const weekday = new Date(Date.UTC(today.year, today.month - 1, today.day)).getUTCDay();
  const offset = (weekday + 6) % 7;
  return normalize(today.year, today.month, today.day - offset - weeksBack * 7);
};

/** The provider's time zone, defaulted like every other provider screen. */
export const providerZone = (timezone: string | null | undefined): string =>
  resolveProviderTimeZone(timezone);

/** Monday 00:00 of the week holding `now`, in `tz`. */
export function startOfWeek(now: Date, tz: string): Date {
  return midnight(weekStartDate(now, tz), tz);
}

/**
 * This month so far, and the same span of last month (Nov 1 to 26, 3pm vs
 * Oct 1 to 26, 3pm), so a part month is never compared with a whole one.
 */
export function monthToDateWindows(
  now: Date,
  tz: string,
): {
  current: { start: Date; end: Date; key: string };
  prior: { start: Date; end: Date; key: string };
} {
  const currentDate = monthStartDate(now, tz);
  const priorDate = monthStartDate(now, tz, 1);
  const start = midnight(currentDate, tz);
  const priorStart = midnight(priorDate, tz);
  const elapsed = now.getTime() - start.getTime();
  // Day 31 of a 30-day month stops at the end of last month.
  const priorEnd = new Date(Math.min(priorStart.getTime() + elapsed, start.getTime()));
  return {
    current: { start, end: now, key: keyOf(currentDate) },
    prior: { start: priorStart, end: priorEnd, key: keyOf(priorDate) },
  };
}

/** Revenue per week (Monday start, local), oldest first; the last is the current part week. */
export function bucketWeekly(
  invoices: ReadonlyArray<PaidInvoiceRow>,
  weeks: number,
  now: Date,
  tz: string,
): RevenueBucket[] {
  const dates = Array.from({ length: weeks }, (_, i) => weekStartDate(now, tz, weeks - 1 - i));
  const starts = dates.map((d) => midnight(d, tz).getTime());
  const buckets = dates.map((d) => ({ start: keyOf(d), cents: 0 }));
  for (const inv of invoices) {
    if (!inv.paidAt) continue;
    const t = inv.paidAt.getTime();
    if (t < starts[0]! || t > now.getTime()) continue;
    // The last week starting at or before the payment (weeks can be 167 or 169 hours).
    let index = starts.length - 1;
    while (index > 0 && starts[index]! > t) index -= 1;
    buckets[index]!.cents += invoiceCollectedCents(inv);
  }
  return buckets;
}

/** Revenue per local calendar month, oldest first; the last bucket is this (part) month. */
export function bucketMonthly(
  invoices: ReadonlyArray<PaidInvoiceRow>,
  months: number,
  now: Date,
  tz: string,
): RevenueBucket[] {
  const dates = Array.from({ length: months }, (_, i) => monthStartDate(now, tz, months - 1 - i));
  const buckets = dates.map((d) => ({ start: keyOf(d), cents: 0 }));
  const index = new Map(buckets.map((b, i) => [b.start.slice(0, 7), i]));
  for (const inv of invoices) {
    if (!inv.paidAt || inv.paidAt.getTime() > now.getTime()) continue;
    const i = index.get(keyOf(localDateOf(inv.paidAt, tz)).slice(0, 7));
    if (i !== undefined) buckets[i]!.cents += invoiceCollectedCents(inv);
  }
  return buckets;
}

/** Paid invoices with paidAt in [start, end]. */
export async function loadPaidInvoices(
  providerProfileId: string,
  start: Date,
  end: Date,
): Promise<PaidInvoiceRow[]> {
  return prisma.invoice.findMany({
    where: {
      providerProfileId,
      status: COLLECTED_INVOICE_STATUS,
      paidAt: { gte: start, lte: end },
    },
    select: {
      totalCents: true,
      tipCents: true,
      refundedCents: true,
      paidAt: true,
      bookingId: true,
      sentVia: true,
    },
  });
}

/** Everything the customer owes now. */
export async function loadOwedCents(providerProfileId: string): Promise<number> {
  const owed = await prisma.invoice.aggregate({
    where: { providerProfileId, status: { in: [...OWED_INVOICE_STATUSES] } },
    _sum: { totalCents: true },
  });
  return owed._sum.totalCents ?? 0;
}

const inWindow = (d: Date | null, start: Date, end: Date): boolean =>
  d !== null && d.getTime() >= start.getTime() && d.getTime() <= end.getTime();

export type RevenueSnapshot = {
  /** This month so far. */
  monthToDate: { start: string; revenueCents: number; jobsDone: number };
  /** The same span of last month. */
  priorMonthToDate: { start: string; revenueCents: number };
  changePercent: number | null;
  /** Last 8 weeks, oldest first, the current week last. */
  weekly: RevenueBucket[];
  owedCents: number;
};

export const SNAPSHOT_WEEKS = 8;

/** Month to date vs the same span last month, the weekly trend, and owed. */
export async function getRevenueSnapshot(
  providerProfileId: string,
  timezone: string | null | undefined,
  now = new Date(),
): Promise<RevenueSnapshot> {
  const tz = providerZone(timezone);
  const { current, prior } = monthToDateWindows(now, tz);
  const trendStart = midnight(weekStartDate(now, tz, SNAPSHOT_WEEKS - 1), tz);
  const loadFrom = new Date(Math.min(prior.start.getTime(), trendStart.getTime()));

  const [invoices, completedBookings, owedCents] = await Promise.all([
    loadPaidInvoices(providerProfileId, loadFrom, now),
    loadJobsDoneBookings(providerProfileId, { gte: current.start, lte: now }),
    loadOwedCents(providerProfileId),
  ]);

  const mtd = invoices.filter((inv) => inWindow(inv.paidAt, current.start, current.end));
  const priorMtd = invoices.filter((inv) => inWindow(inv.paidAt, prior.start, prior.end));
  const mtdCents = revenueCents(mtd);
  const priorCents = revenueCents(priorMtd);

  return {
    monthToDate: {
      start: current.key,
      revenueCents: mtdCents,
      jobsDone: countJobsDone(completedBookings, mtd),
    },
    priorMonthToDate: { start: prior.key, revenueCents: priorCents },
    changePercent: percentChange(mtdCents, priorCents),
    weekly: bucketWeekly(invoices, SNAPSHOT_WEEKS, now, tz),
    owedCents,
  };
}

export type RevenueSeriesMode = "weeks" | "12w" | "months";

export const SERIES_LENGTH: Record<RevenueSeriesMode, { unit: "week" | "month"; count: number }> = {
  weeks: { unit: "week", count: 8 },
  "12w": { unit: "week", count: 12 },
  months: { unit: "month", count: 12 },
};

export type RevenueSeries = {
  mode: RevenueSeriesMode;
  unit: "week" | "month";
  buckets: RevenueBucket[];
  totalCents: number;
  /** The same length of time just before the range. */
  priorTotalCents: number;
  changePercent: number | null;
};

/** Bars for "Revenue over time" with the total vs the prior range. */
export async function getRevenueSeries(
  providerProfileId: string,
  mode: RevenueSeriesMode,
  timezone: string | null | undefined,
  now = new Date(),
): Promise<RevenueSeries> {
  const tz = providerZone(timezone);
  const { unit, count } = SERIES_LENGTH[mode];
  const rangeStart =
    unit === "week"
      ? midnight(weekStartDate(now, tz, count - 1), tz)
      : midnight(monthStartDate(now, tz, count - 1), tz);
  const priorStart =
    unit === "week"
      ? midnight(weekStartDate(now, tz, 2 * count - 1), tz)
      : midnight(monthStartDate(now, tz, 2 * count - 1), tz);
  // The prior range covers the same elapsed time, so a part week or month is fair.
  const priorEnd = new Date(priorStart.getTime() + (now.getTime() - rangeStart.getTime()));

  const invoices = await loadPaidInvoices(providerProfileId, priorStart, now);
  const buckets =
    unit === "week"
      ? bucketWeekly(invoices, count, now, tz)
      : bucketMonthly(invoices, count, now, tz);
  const totalCents = buckets.reduce((sum, b) => sum + b.cents, 0);
  const priorTotalCents = revenueCents(
    invoices.filter((inv) => inWindow(inv.paidAt, priorStart, priorEnd)),
  );

  return {
    mode,
    unit,
    buckets,
    totalCents,
    priorTotalCents,
    changePercent: percentChange(totalCents, priorTotalCents),
  };
}

export type RevenueBucketJob = {
  invoiceId: string;
  customerName: string;
  invoiceNumber: string;
  paidAt: string;
  cents: number;
};

/** The paid invoices behind one bar, newest first (tap a bar to see that week's jobs). */
export async function getRevenueBucketJobs(
  providerProfileId: string,
  unit: "week" | "month",
  /** The bar's local start date, YYYY-MM-DD. */
  startKey: string,
  timezone: string | null | undefined,
  now = new Date(),
): Promise<{ jobs: RevenueBucketJob[]; totalCount: number }> {
  const tz = providerZone(timezone);
  const [year, month, day] = startKey.split("-").map(Number) as [number, number, number];
  const startDate = { year, month, day };
  const nextDate =
    unit === "week" ? normalize(year, month, day + 7) : normalize(year, month + 1, 1);
  const start = midnight(startDate, tz);
  const end = new Date(Math.min(midnight(nextDate, tz).getTime() - 1, now.getTime()));
  const where = {
    providerProfileId,
    status: COLLECTED_INVOICE_STATUS,
    paidAt: { gte: start, lte: end },
  };
  const [rows, totalCount] = await Promise.all([
    prisma.invoice.findMany({
      where,
      select: {
        id: true,
        customerName: true,
        invoiceNumber: true,
        paidAt: true,
        totalCents: true,
        tipCents: true,
        refundedCents: true,
      },
      orderBy: { paidAt: "desc" },
      take: BUCKET_JOBS_LIMIT,
    }),
    prisma.invoice.count({ where }),
  ]);
  return {
    totalCount,
    jobs: rows.map((row) => ({
      invoiceId: row.id,
      customerName: row.customerName,
      invoiceNumber: row.invoiceNumber,
      paidAt: (row.paidAt ?? start).toISOString(),
      cents: invoiceCollectedCents(row),
    })),
  };
}

/** Jobs sent for one bar; the card shows the true total with "+N more". */
export const BUCKET_JOBS_LIMIT = 50;
