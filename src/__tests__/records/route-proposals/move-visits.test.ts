// Lasting route moves end to end against an in-memory calendar: generate a
// plan's visits, move one with the weekly route, generate again, and check
// that every slot has exactly one visit, on the moved day, with none
// duplicated or dropped (re-review Nov 28: +5 duplicated, -4 dropped).

import { beforeEach, describe, expect, it, vi } from "vitest";

type Row = {
  id: string;
  scheduledAt: Date;
  routeSlotAt: Date | null;
  status: string;
  rescheduleStatus: string | null;
  timeLock: string;
};

const world = vi.hoisted(() => ({
  bookings: [] as Row[],
  offset: null as number | null,
  frequency: "weekly",
  interval: 1,
  nextId: 1,
  endDate: null as Date | null,
  season: null as null | { start: number; end: number; through: number },
}));

vi.mock("@/records/lib/prisma", () => ({
  prisma: {
    recurrenceRule: {
      findMany: async () => [
        {
          id: "rule-1",
          frequency: world.frequency,
          interval: world.interval,
          endDate: world.endDate,
          providerProfile: { timezone: "UTC" },
          serviceAgreement: {
            id: "sa1",
            status: "active",
            seasonStartMonth: world.season?.start ?? null,
            seasonEndMonth: world.season?.end ?? null,
            renewedThroughSeason: world.season?.through ?? null,
            routeDayOffset: world.offset,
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
          },
          bookings: [...world.bookings]
            .sort((a, b) => a.scheduledAt.getTime() - b.scheduledAt.getTime())
            .map((b) => ({
              ...b,
              source: "manual",
              importBatchId: null,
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
            })),
        },
      ],
    },
    $transaction: async (fn: (tx: unknown) => Promise<unknown>) =>
      fn({
        booking: {
          create: async ({ data }: { data: { scheduledAt: Date; routeSlotAt?: Date } }) => {
            const row: Row = {
              id: `g${world.nextId++}`,
              scheduledAt: data.scheduledAt,
              routeSlotAt: data.routeSlotAt ?? null,
              status: "accepted",
              rescheduleStatus: null,
              timeLock: "flexible",
            };
            world.bookings.push(row);
            return { id: row.id, estimatedDurationMin: 45 };
          },
        },
        jobDay: { findFirst: async () => null },
      }),
  },
}));
vi.mock("@/records/inngest/client", () => ({
  inngest: { send: vi.fn(), createFunction: vi.fn(() => ({})) },
}));
vi.mock("@/records/lib/jobs/job-days", () => ({
  createInitialJobDay: vi.fn(),
  // The real one moves the JobDay and mirrors it onto Booking.scheduledAt.
  updateJobDay: async (
    _tx: unknown,
    { jobDayId, startsAt }: { jobDayId: string; startsAt: Date },
  ) => {
    const row = world.bookings.find((b) => `${b.id}-d` === jobDayId)!;
    row.scheduledAt = startsAt;
    return { bookingId: row.id };
  },
}));

import { generateRecurringBookings } from "@/records/inngest/functions/recurrence-generator";
import { movePlanVisitsFrom } from "@/records/lib/route-proposals/move-visits";
import { parseQuietStart, noticeAtFor } from "@/records/lib/route-proposals/week-window";

const DAY = 24 * 60 * 60_000;
const shift = (d: Date, days: number) => new Date(d.getTime() + days * DAY);

const tx = {
  booking: {
    findFirst: async ({ where }: { where: { id: string } }) =>
      world.bookings.find((b) => b.id === where.id) ?? null,
    findMany: async ({ where }: { where: { scheduledAt: { gt: Date }; id: { not: string } } }) =>
      world.bookings
        .filter(
          (b) =>
            b.status === "accepted" &&
            b.rescheduleStatus !== "pending" &&
            b.scheduledAt.getTime() > where.scheduledAt.gt.getTime() &&
            b.id !== where.id.not,
        )
        .sort((a, b) => a.scheduledAt.getTime() - b.scheduledAt.getTime())
        .map((b) => ({ ...b, jobDays: [{ timeLock: b.timeLock }] })),
    update: async ({ where, data }: { where: { id: string }; data: Partial<Row> }) => {
      Object.assign(world.bookings.find((b) => b.id === where.id)!, data);
    },
  },
  jobDay: {
    findMany: async ({ where }: { where: { bookingId: string } }) => {
      const b = world.bookings.find((x) => x.id === where.bookingId)!;
      return [{ id: `${b.id}-d`, startsAt: b.scheduledAt }];
    },
  },
  serviceAgreement: {
    findUnique: async () => {
      const first = [...world.bookings].sort(
        (a, b) => a.scheduledAt.getTime() - b.scheduledAt.getTime(),
      )[0];
      return {
        routeDayOffset: world.offset,
        providerProfile: { timezone: "UTC" },
        recurrenceRule: {
          frequency: world.frequency,
          interval: world.interval,
          bookings: first
            ? [{ scheduledAt: first.scheduledAt, routeSlotAt: first.routeSlotAt }]
            : [],
        },
      };
    },
    update: async ({ data }: { data: { routeDayOffset: number } }) => {
      world.offset = data.routeDayOffset;
    },
  },
};

const ANCHOR = new Date("2027-03-05T09:00:00Z"); // a Friday, done
const T0 = new Date("2027-03-06T12:00:00Z");

function start(frequency: string, interval: number) {
  world.bookings = [
    {
      id: "anchor",
      scheduledAt: ANCHOR,
      routeSlotAt: null,
      status: "completed",
      rescheduleStatus: null,
      timeLock: "flexible",
    },
  ];
  world.offset = null;
  world.frequency = frequency;
  world.interval = interval;
  world.nextId = 1;
  world.endDate = null;
  world.season = null;
}

const live = () => world.bookings.filter((b) => b.status !== "cancelled" && b.id !== "anchor");
const upcoming = () => live().sort((a, b) => a.scheduledAt.getTime() - b.scheduledAt.getTime());

async function routeMove(bookingId: string, days: number) {
  const b = world.bookings.find((x) => x.id === bookingId)!;
  return movePlanVisitsFrom(tx as never, {
    providerProfileId: "pp1",
    serviceAgreementId: "sa1",
    bookingId,
    firstTo: shift(b.scheduledAt, days),
    minDate: "2027-03-01",
  });
}

function expectOneVisitPerSlot(offset: number, from: Date) {
  const rows = live();
  const slots = rows.map((b) => (b.routeSlotAt ?? b.scheduledAt).getTime());
  expect(new Set(slots).size, "each slot has one visit").toBe(slots.length);
  const times = rows.map((b) => b.scheduledAt.getTime());
  expect(new Set(times).size, "no two visits at the same time").toBe(times.length);
  for (const b of rows) {
    const slot = b.routeSlotAt ?? b.scheduledAt;
    if (slot.getTime() >= from.getTime()) {
      expect(b.scheduledAt.toISOString(), `slot ${slot.toISOString()}`).toBe(
        shift(slot, offset).toISOString(),
      );
    }
  }
}

beforeEach(() => vi.clearAllMocks());

const PLANS: Array<[string, string, number]> = [
  ["weekly", "weekly", 1],
  ["every 2 weeks", "weekly", 2],
  ["monthly", "monthly", 1],
];

describe.each(PLANS)("a %s plan moved by the route", (_label, frequency, interval) => {
  it.each([4, 5, 6, -4, -6])("moves %i days with no duplicate or dropped visit", async (days) => {
    start(frequency, interval);
    await generateRecurringBookings(T0);
    const before = upcoming();
    expect(before.length).toBeGreaterThan(0);
    const first = before[0]!;
    const firstSlot = first.scheduledAt;

    const result = await routeMove(first.id, days);
    expect(result.lasting).toBe(true);
    expect(world.offset).toBe(days); // stored raw, never wrapped
    expectOneVisitPerSlot(days, firstSlot);

    // The next daily runs extend the window: new visits land on the moved day.
    await generateRecurringBookings(shift(T0, 30));
    await generateRecurringBookings(shift(T0, 70));
    expectOneVisitPerSlot(days, firstSlot);
    expect(live().length).toBeGreaterThan(before.length);
  });
});

describe("a plan's last visit at its end date or season end", () => {
  const visitForSlot = (slot: string) =>
    live().find((b) => (b.routeSlotAt ?? b.scheduledAt).toISOString() === slot);

  // Moved +4 (Friday to Tuesday), the last slot's visit lands after the plan
  // ends. It is kept either way: whether it was already on the calendar when
  // the plan moved (inside the 40-day window) or generated afterwards.
  async function lastVisitAfterMove(movedAt: Date, lastSlot: string): Promise<Row | undefined> {
    await generateRecurringBookings(movedAt);
    const first = upcoming().find((b) => b.scheduledAt.getTime() > movedAt.getTime())!;
    const result = await routeMove(first.id, 4);
    expect(result.lasting).toBe(true);
    for (let day = 10; day <= 120; day += 10) await generateRecurringBookings(shift(movedAt, day));
    return visitForSlot(lastSlot);
  }

  it.each([
    ["already on the calendar", new Date("2027-04-01T12:00:00Z")],
    ["generated after the move", new Date("2027-03-06T12:00:00Z")],
  ])("end date: keeps the last visit when it was %s", async (_label, movedAt) => {
    start("weekly", 1);
    world.endDate = new Date("2027-04-30T23:59:59Z"); // last slot Fri Apr 30
    const last = await lastVisitAfterMove(movedAt, "2027-04-30T09:00:00.000Z");
    expect(last?.scheduledAt.toISOString()).toBe("2027-05-04T09:00:00.000Z");
    expect(live().filter((b) => (b.routeSlotAt ?? b.scheduledAt) > world.endDate!)).toEqual([]);
  });

  it.each([
    ["already on the calendar", new Date("2027-10-01T12:00:00Z")],
    ["generated after the move", new Date("2027-09-10T12:00:00Z")],
  ])("season end: keeps Oct 29 (moved to Nov 2) when it was %s", async (_label, movedAt) => {
    start("weekly", 1);
    world.season = { start: 3, end: 10, through: 2027 };
    const last = await lastVisitAfterMove(movedAt, "2027-10-29T09:00:00.000Z");
    expect(last?.scheduledAt.toISOString()).toBe("2027-11-02T09:00:00.000Z");
    expect(live().filter((b) => (b.routeSlotAt ?? b.scheduledAt).getUTCMonth() >= 10)).toEqual([]);
  });
});

describe("hand-moved visits", () => {
  it("a date-only hand move is a one-week move: no offset, later visits stay", async () => {
    start("weekly", 1);
    await generateRecurringBookings(T0);
    const [first, second] = upcoming();
    first!.scheduledAt = shift(first!.scheduledAt, 1); // the owner dragged it to Saturday
    const result = await routeMove(first!.id, -4);
    expect(result).toMatchObject({ lasting: false });
    expect(result.moved.map((m) => m.bookingId)).toEqual([first!.id]);
    expect(world.offset).toBeNull();
    expect(second!.scheduledAt.getUTCDay()).toBe(5);
    expect(first!.routeSlotAt).toBeNull();
  });

  it("a time-only hand move is a one-week move too", async () => {
    start("weekly", 1);
    await generateRecurringBookings(T0);
    const [first, second] = upcoming();
    first!.scheduledAt = new Date(first!.scheduledAt.getTime() + 2 * 60 * 60_000); // 11:00
    const result = await routeMove(first!.id, -2);
    expect(result.lasting).toBe(false);
    expect(world.offset).toBeNull();
    expect(second!.scheduledAt.getUTCDay()).toBe(5);
  });

  it("a later visit moved by hand stays where the owner put it", async () => {
    start("weekly", 1);
    await generateRecurringBookings(T0);
    const [first, second, third] = upcoming();
    second!.scheduledAt = shift(second!.scheduledAt, 1);
    third!.timeLock = "fixed";
    await routeMove(first!.id, -2);
    expect(world.offset).toBe(-2);
    expect(second!.scheduledAt.getUTCDay()).toBe(6);
    expect(third!.scheduledAt.getUTCDay()).toBe(5);
  });

  it("a second move replaces the offset instead of adding to it", async () => {
    start("weekly", 1);
    await generateRecurringBookings(T0);
    const [first, second] = upcoming();
    await routeMove(first!.id, -2); // Friday to Wednesday
    await routeMove(second!.id, -1); // that plan's Wednesday to Tuesday
    expect(world.offset).toBe(-3);
    expectOneVisitPerSlot(-3, second!.routeSlotAt!);
  });
});

describe("day-ahead timing", () => {
  it("reads quiet hours and sends before them", () => {
    expect(parseQuietStart("20:30")).toBe(20 * 60 + 30);
    expect(parseQuietStart(null)).toBe(21 * 60);
    expect(parseQuietStart("00:30")).toBe(24 * 60);
    const now = new Date("2027-03-01T12:00:00Z");
    expect(noticeAtFor("2027-03-03", "2027-03-04", now, "UTC").toISOString()).toBe(
      "2027-03-02T17:00:00.000Z",
    );
    // Quiet from 5:30 PM: the text goes at 4:45 PM.
    expect(noticeAtFor("2027-03-03", "2027-03-04", now, "UTC", 17 * 60 + 30).toISOString()).toBe(
      "2027-03-02T16:45:00.000Z",
    );
  });
});
