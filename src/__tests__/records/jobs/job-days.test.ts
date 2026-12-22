import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Prisma } from "@/records/db/client";
import {
  LastJobDayError,
  addJobDay,
  createInitialJobDay,
  createJobDaysForBooking,
  jobDaysToSlotConflictRows,
  removeJobDay,
  syncBookingScheduledAt,
  updateJobDay,
} from "@/records/lib/jobs/job-days";

type JobDayRow = {
  id: string;
  bookingId: string;
  providerProfileId: string;
  startsAt: Date;
  estimatedDurationMin: number | null;
  sortOrder: number;
  notes: string | null;
  status: string;
  timeLock: "flexible" | "fixed";
};

function makeTx(seed: JobDayRow[] = []) {
  const days = [...seed];
  let idSeq = 1;
  const bookingUpdate = vi.fn(async () => ({}));

  const tx = {
    jobDay: {
      findFirst: vi.fn(
        async ({
          where,
          orderBy,
        }: {
          where: { bookingId: string };
          orderBy: { startsAt: "asc" | "desc" };
        }) => {
          const matches = days
            .filter((d) => d.bookingId === where.bookingId)
            .sort((a, b) =>
              orderBy.startsAt === "asc"
                ? a.startsAt.getTime() - b.startsAt.getTime()
                : b.startsAt.getTime() - a.startsAt.getTime(),
            );
          return matches[0]
            ? {
                startsAt: matches[0].startsAt,
                estimatedDurationMin: matches[0].estimatedDurationMin,
              }
            : null;
        },
      ),
      findUnique: vi.fn(async ({ where }: { where: { id: string } }) => {
        const row = days.find((d) => d.id === where.id);
        return row ? { bookingId: row.bookingId, startsAt: row.startsAt } : null;
      }),
      create: vi.fn(
        async ({
          data,
          select,
        }: {
          data: Omit<JobDayRow, "id" | "status"> & { status?: string };
          select?: { id?: boolean };
        }) => {
          const row: JobDayRow = {
            id: `day-${idSeq++}`,
            bookingId: data.bookingId,
            providerProfileId: data.providerProfileId,
            startsAt: data.startsAt,
            estimatedDurationMin: data.estimatedDurationMin ?? null,
            sortOrder: data.sortOrder,
            notes: data.notes ?? null,
            status: data.status ?? "not_started",
            timeLock: data.timeLock ?? "flexible",
          };
          days.push(row);
          if (select?.id) return { id: row.id };
          return row;
        },
      ),
      update: vi.fn(
        async ({ where, data }: { where: { id: string }; data: Partial<JobDayRow> }) => {
          const idx = days.findIndex((d) => d.id === where.id);
          if (idx < 0) throw new Error("not found");
          days[idx] = { ...days[idx]!, ...data };
          return days[idx];
        },
      ),
      delete: vi.fn(async ({ where }: { where: { id: string } }) => {
        const idx = days.findIndex((d) => d.id === where.id);
        if (idx < 0) throw new Error("not found");
        const [removed] = days.splice(idx, 1);
        return removed;
      }),
      count: vi.fn(
        async ({ where }: { where: { bookingId: string } }) =>
          days.filter((d) => d.bookingId === where.bookingId).length,
      ),
      aggregate: vi.fn(async ({ where }: { where: { bookingId: string } }) => {
        const matches = days.filter((d) => d.bookingId === where.bookingId);
        const max = matches.reduce((m, d) => Math.max(m, d.sortOrder), -1);
        return { _max: { sortOrder: matches.length === 0 ? null : max } };
      }),
    },
    booking: {
      update: bookingUpdate,
    },
    jobDayClockPrompt: {
      updateMany: vi.fn(async () => ({ count: 0 })),
    },
  };

  return {
    tx: tx as unknown as Prisma.TransactionClient,
    days,
    bookingUpdate,
  };
}

describe("job-days", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe("syncBookingScheduledAt", () => {
    it("mirrors earliest JobDay startsAt + duration onto Booking", async () => {
      const { tx, bookingUpdate } = makeTx([
        {
          id: "d2",
          bookingId: "b1",
          providerProfileId: "p1",
          startsAt: new Date("2026-07-12T14:00:00Z"),
          estimatedDurationMin: 90,
          sortOrder: 1,
          notes: null,
          status: "not_started",
          timeLock: "flexible",
        },
        {
          id: "d1",
          bookingId: "b1",
          providerProfileId: "p1",
          startsAt: new Date("2026-07-10T09:00:00Z"),
          estimatedDurationMin: 60,
          sortOrder: 0,
          notes: null,
          status: "not_started",
          timeLock: "flexible",
        },
      ]);

      await syncBookingScheduledAt(tx, "b1");

      expect(bookingUpdate).toHaveBeenCalledWith({
        where: { id: "b1" },
        data: {
          scheduledAt: new Date("2026-07-10T09:00:00Z"),
          estimatedDurationMin: 60,
        },
      });
    });

    it("throws LastJobDayError when the booking has no days", async () => {
      const { tx } = makeTx();
      await expect(syncBookingScheduledAt(tx, "orphan")).rejects.toBeInstanceOf(LastJobDayError);
    });
  });

  describe("createJobDaysForBooking", () => {
    it("creates days sorted by startsAt and syncs the mirror", async () => {
      const { tx, days, bookingUpdate } = makeTx();

      const result = await createJobDaysForBooking(tx, {
        bookingId: "b1",
        providerProfileId: "p1",
        days: [
          {
            startsAt: new Date("2026-07-12T10:00:00Z"),
            estimatedDurationMin: 120,
          },
          {
            startsAt: new Date("2026-07-10T09:00:00Z"),
            estimatedDurationMin: 60,
          },
          {
            startsAt: new Date("2026-07-11T09:00:00Z"),
            estimatedDurationMin: 60,
          },
        ],
      });

      expect(result.ids).toHaveLength(3);
      expect(days.map((d) => d.startsAt.toISOString())).toEqual([
        "2026-07-10T09:00:00.000Z",
        "2026-07-11T09:00:00.000Z",
        "2026-07-12T10:00:00.000Z",
      ]);
      expect(days.map((d) => d.sortOrder)).toEqual([0, 1, 2]);
      expect(bookingUpdate).toHaveBeenCalledWith({
        where: { id: "b1" },
        data: {
          scheduledAt: new Date("2026-07-10T09:00:00Z"),
          estimatedDurationMin: 60,
        },
      });
    });

    it("rejects an empty days array", async () => {
      const { tx } = makeTx();
      await expect(
        createJobDaysForBooking(tx, {
          bookingId: "b1",
          providerProfileId: "p1",
          days: [],
        }),
      ).rejects.toThrow(/at least one day/);
    });
  });

  describe("createInitialJobDay", () => {
    it("creates a single day and syncs", async () => {
      const { tx, days, bookingUpdate } = makeTx();
      const { id } = await createInitialJobDay(tx, {
        bookingId: "b1",
        providerProfileId: "p1",
        startsAt: new Date("2026-07-10T09:00:00Z"),
        estimatedDurationMin: 45,
        timeLock: "fixed",
      });
      expect(id).toBeTruthy();
      expect(days).toHaveLength(1);
      expect(days[0]!.timeLock).toBe("fixed");
      expect(bookingUpdate).toHaveBeenCalledTimes(1);
    });
  });

  describe("addJobDay / updateJobDay / removeJobDay", () => {
    it("addJobDay appends with next sortOrder and re-syncs", async () => {
      const { tx, days, bookingUpdate } = makeTx([
        {
          id: "day-existing",
          bookingId: "b1",
          providerProfileId: "p1",
          startsAt: new Date("2026-07-10T09:00:00Z"),
          estimatedDurationMin: 60,
          sortOrder: 0,
          notes: null,
          status: "not_started",
          timeLock: "flexible",
        },
      ]);

      await addJobDay(tx, {
        bookingId: "b1",
        providerProfileId: "p1",
        startsAt: new Date("2026-07-11T09:00:00Z"),
        estimatedDurationMin: 90,
      });

      expect(days).toHaveLength(2);
      expect(days[1]!.sortOrder).toBe(1);
      // Earliest is still day 1: mirror stays on July 10
      expect(bookingUpdate).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            scheduledAt: new Date("2026-07-10T09:00:00Z"),
          }),
        }),
      );
    });

    it("updateJobDay that moves a day earlier shifts Booking.scheduledAt", async () => {
      const { tx, bookingUpdate } = makeTx([
        {
          id: "d1",
          bookingId: "b1",
          providerProfileId: "p1",
          startsAt: new Date("2026-07-10T09:00:00Z"),
          estimatedDurationMin: 60,
          sortOrder: 0,
          notes: null,
          status: "not_started",
          timeLock: "flexible",
        },
        {
          id: "d2",
          bookingId: "b1",
          providerProfileId: "p1",
          startsAt: new Date("2026-07-11T09:00:00Z"),
          estimatedDurationMin: 60,
          sortOrder: 1,
          notes: null,
          status: "not_started",
          timeLock: "flexible",
        },
      ]);

      await updateJobDay(tx, {
        jobDayId: "d2",
        startsAt: new Date("2026-07-09T08:00:00Z"),
        estimatedDurationMin: 30,
      });

      expect(bookingUpdate).toHaveBeenLastCalledWith({
        where: { id: "b1" },
        data: {
          scheduledAt: new Date("2026-07-09T08:00:00Z"),
          estimatedDurationMin: 30,
        },
      });
    });

    it("removeJobDay syncs after deletion", async () => {
      const { tx, days, bookingUpdate } = makeTx([
        {
          id: "d1",
          bookingId: "b1",
          providerProfileId: "p1",
          startsAt: new Date("2026-07-10T09:00:00Z"),
          estimatedDurationMin: 60,
          sortOrder: 0,
          notes: null,
          status: "not_started",
          timeLock: "flexible",
        },
        {
          id: "d2",
          bookingId: "b1",
          providerProfileId: "p1",
          startsAt: new Date("2026-07-11T09:00:00Z"),
          estimatedDurationMin: 90,
          sortOrder: 1,
          notes: null,
          status: "not_started",
          timeLock: "flexible",
        },
      ]);

      await removeJobDay(tx, "d1");

      expect(days).toHaveLength(1);
      expect(days[0]!.id).toBe("d2");
      expect(bookingUpdate).toHaveBeenCalledWith({
        where: { id: "b1" },
        data: {
          scheduledAt: new Date("2026-07-11T09:00:00Z"),
          estimatedDurationMin: 90,
        },
      });
    });

    it("refuses to remove the last JobDay", async () => {
      const { tx, days } = makeTx([
        {
          id: "only",
          bookingId: "b1",
          providerProfileId: "p1",
          startsAt: new Date("2026-07-10T09:00:00Z"),
          estimatedDurationMin: 60,
          sortOrder: 0,
          notes: null,
          status: "not_started",
          timeLock: "flexible",
        },
      ]);

      await expect(removeJobDay(tx, "only")).rejects.toBeInstanceOf(LastJobDayError);
      expect(days).toHaveLength(1);
    });
  });

  describe("jobDaysToSlotConflictRows", () => {
    it("carries parent Booking status + holdExpiresAt onto each day row", () => {
      const rows = jobDaysToSlotConflictRows([
        {
          startsAt: new Date("2026-07-10T09:00:00Z"),
          estimatedDurationMin: 60,
          booking: {
            status: "requested",
            holdExpiresAt: new Date("2026-07-10T09:00:00Z"),
          },
        },
        {
          startsAt: new Date("2026-07-11T09:00:00Z"),
          estimatedDurationMin: 120,
          booking: { status: "accepted", holdExpiresAt: null },
        },
      ]);

      expect(rows).toEqual([
        {
          scheduledAt: new Date("2026-07-10T09:00:00Z"),
          estimatedDurationMin: 60,
          status: "requested",
          holdExpiresAt: new Date("2026-07-10T09:00:00Z"),
        },
        {
          scheduledAt: new Date("2026-07-11T09:00:00Z"),
          estimatedDurationMin: 120,
          status: "accepted",
          holdExpiresAt: null,
        },
      ]);
    });
  });
});
