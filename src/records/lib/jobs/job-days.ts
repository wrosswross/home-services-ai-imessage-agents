/**
 * JobDay helpers: the shared seam between Booking (commitment) and JobDay
 * (execution grain). Every create / add / update / remove of a day MUST go
 * through here so `Booking.scheduledAt` stays a denormalized mirror of the
 * earliest JobDay.startsAt.
 */

import type { Prisma } from "@/records/db/client";

type TxClient = Prisma.TransactionClient;

export class LastJobDayError extends Error {
  constructor(bookingId: string) {
    super(
      `Cannot remove the last JobDay from booking ${bookingId}; a booking must always have at least one day.`,
    );
    this.name = "LastJobDayError";
  }
}

export type JobDayInput = {
  startsAt: Date;
  estimatedDurationMin?: number | null;
  sortOrder?: number;
  notes?: string | null;
  timeLock?: "flexible" | "fixed";
  clockMode?: "inherit" | "on" | "off";
};

/**
 * Recompute `Booking.scheduledAt` (+ `estimatedDurationMin`) from the earliest
 * JobDay for this booking. Call after every day mutation, inside the same tx.
 */
export async function syncBookingScheduledAt(tx: TxClient, bookingId: string): Promise<void> {
  const earliest = await tx.jobDay.findFirst({
    where: { bookingId },
    orderBy: { startsAt: "asc" },
    select: { startsAt: true, estimatedDurationMin: true },
  });

  if (!earliest) {
    throw new LastJobDayError(bookingId);
  }

  await tx.booking.update({
    where: { id: bookingId },
    data: {
      scheduledAt: earliest.startsAt,
      estimatedDurationMin: earliest.estimatedDurationMin,
    },
  });
}

/**
 * Create one or more JobDay rows for a booking and sync the scheduledAt mirror.
 * Callers that just created the Booking should pass the same `scheduledAt` as
 * the first day so the mirror stays consistent in the same transaction.
 */
export async function createJobDaysForBooking(
  tx: TxClient,
  args: {
    bookingId: string;
    providerProfileId: string;
    days: JobDayInput[];
  },
): Promise<{ ids: string[] }> {
  if (args.days.length === 0) {
    throw new Error("createJobDaysForBooking requires at least one day");
  }

  const ids: string[] = [];
  // Stable order by startsAt so sortOrder reflects chronological day index.
  const sorted = [...args.days].sort((a, b) => a.startsAt.getTime() - b.startsAt.getTime());

  for (let i = 0; i < sorted.length; i++) {
    const day = sorted[i]!;
    const created = await tx.jobDay.create({
      data: {
        bookingId: args.bookingId,
        providerProfileId: args.providerProfileId,
        startsAt: day.startsAt,
        estimatedDurationMin: day.estimatedDurationMin ?? null,
        sortOrder: day.sortOrder ?? i,
        notes: day.notes ?? null,
        timeLock: day.timeLock ?? "flexible",
        clockMode: day.clockMode ?? "inherit",
      },
      select: { id: true },
    });
    ids.push(created.id);
  }

  await syncBookingScheduledAt(tx, args.bookingId);
  return { ids };
}

/** Convenience: create a single day that mirrors a booking's scheduledAt. */
export async function createInitialJobDay(
  tx: TxClient,
  args: {
    bookingId: string;
    providerProfileId: string;
    startsAt: Date;
    estimatedDurationMin?: number | null;
    timeLock?: "flexible" | "fixed";
    clockMode?: "inherit" | "on" | "off";
  },
): Promise<{ id: string }> {
  const { ids } = await createJobDaysForBooking(tx, {
    bookingId: args.bookingId,
    providerProfileId: args.providerProfileId,
    days: [
      {
        startsAt: args.startsAt,
        estimatedDurationMin: args.estimatedDurationMin ?? null,
        sortOrder: 0,
        timeLock: args.timeLock ?? "flexible",
        clockMode: args.clockMode ?? "inherit",
      },
    ],
  });
  return { id: ids[0]! };
}

export async function addJobDay(
  tx: TxClient,
  args: {
    bookingId: string;
    providerProfileId: string;
    startsAt: Date;
    estimatedDurationMin?: number | null;
    notes?: string | null;
    timeLock?: "flexible" | "fixed";
  },
): Promise<{ id: string }> {
  const maxSort = await tx.jobDay.aggregate({
    where: { bookingId: args.bookingId },
    _max: { sortOrder: true },
  });
  const sortOrder = (maxSort._max.sortOrder ?? -1) + 1;

  const created = await tx.jobDay.create({
    data: {
      bookingId: args.bookingId,
      providerProfileId: args.providerProfileId,
      startsAt: args.startsAt,
      estimatedDurationMin: args.estimatedDurationMin ?? null,
      sortOrder,
      notes: args.notes ?? null,
      timeLock: args.timeLock ?? "flexible",
    },
    select: { id: true },
  });

  await syncBookingScheduledAt(tx, args.bookingId);
  return created;
}

export async function updateJobDay(
  tx: TxClient,
  args: {
    jobDayId: string;
    startsAt?: Date;
    estimatedDurationMin?: number | null;
    notes?: string | null;
    status?: "not_started" | "in_progress" | "completed";
    startedAt?: Date | null;
    completedAt?: Date | null;
    timeLock?: "flexible" | "fixed";
    clockMode?: "inherit" | "on" | "off";
  },
): Promise<{ bookingId: string }> {
  const existing = await tx.jobDay.findUnique({
    where: { id: args.jobDayId },
    select: { bookingId: true, startsAt: true },
  });
  if (!existing) {
    throw new Error(`JobDay ${args.jobDayId} not found`);
  }

  await tx.jobDay.update({
    where: { id: args.jobDayId },
    data: {
      ...(args.startsAt !== undefined ? { startsAt: args.startsAt } : {}),
      ...(args.estimatedDurationMin !== undefined
        ? { estimatedDurationMin: args.estimatedDurationMin }
        : {}),
      ...(args.notes !== undefined ? { notes: args.notes } : {}),
      ...(args.status !== undefined ? { status: args.status } : {}),
      ...(args.startedAt !== undefined ? { startedAt: args.startedAt } : {}),
      ...(args.completedAt !== undefined ? { completedAt: args.completedAt } : {}),
      ...(args.timeLock !== undefined ? { timeLock: args.timeLock } : {}),
      ...(args.clockMode !== undefined ? { clockMode: args.clockMode } : {}),
    },
  });

  if (args.startsAt !== undefined && args.startsAt.getTime() !== existing.startsAt.getTime()) {
    await cancelStaleClockPrompts(tx, args.jobDayId, args.startsAt);
  }

  await syncBookingScheduledAt(tx, existing.bookingId);
  return { bookingId: existing.bookingId };
}

/** Rescheduling cancels the old prompt snapshot so a new one may be produced. */
export async function cancelStaleClockPrompts(
  tx: TxClient,
  jobDayId: string,
  nextStartsAt: Date,
  now: Date = new Date(),
): Promise<void> {
  await tx.jobDayClockPrompt.updateMany({
    where: {
      jobDayId,
      cancelledAt: null,
      scheduledStartSnapshot: { not: nextStartsAt },
    },
    data: { cancelledAt: now },
  });
}

/**
 * Remove a JobDay. Throws {@link LastJobDayError} if this would leave the
 * booking with zero days: the booking must always retain an execution grain.
 */
export async function removeJobDay(tx: TxClient, jobDayId: string): Promise<{ bookingId: string }> {
  const existing = await tx.jobDay.findUnique({
    where: { id: jobDayId },
    select: { bookingId: true },
  });
  if (!existing) {
    throw new Error(`JobDay ${jobDayId} not found`);
  }

  const count = await tx.jobDay.count({
    where: { bookingId: existing.bookingId },
  });
  if (count <= 1) {
    throw new LastJobDayError(existing.bookingId);
  }

  await tx.jobDay.delete({ where: { id: jobDayId } });
  await syncBookingScheduledAt(tx, existing.bookingId);
  return { bookingId: existing.bookingId };
}

/**
 * Map JobDay rows (+ parent Booking hold fields) into the SlotConflictRow
 * shape expected by `slotIsTaken` / `isActiveBlocker`. Call sites query
 * JobDay and feed this. Do not change holds.ts itself.
 */
export function jobDaysToSlotConflictRows(
  days: Array<{
    startsAt: Date;
    estimatedDurationMin: number | null;
    booking: { status: string; holdExpiresAt: Date | null };
  }>,
): Array<{
  scheduledAt: Date;
  estimatedDurationMin: number | null;
  status: string;
  holdExpiresAt: Date | null;
}> {
  return days.map((d) => ({
    scheduledAt: d.startsAt,
    estimatedDurationMin: d.estimatedDurationMin,
    status: d.booking.status,
    holdExpiresAt: d.booking.holdExpiresAt,
  }));
}

type JobDayReader = {
  jobDay: {
    findMany: Prisma.TransactionClient["jobDay"]["findMany"];
  };
};

/**
 * Load JobDay rows in a time window as SlotConflictRows. A multi-day job
 * blocks every day it occupies because each day is its own row.
 */
export async function loadSlotConflictRows(
  db: JobDayReader,
  providerProfileId: string,
  windowStart: Date,
  windowEnd: Date,
): Promise<
  Array<{
    scheduledAt: Date;
    estimatedDurationMin: number | null;
    status: string;
    holdExpiresAt: Date | null;
  }>
> {
  const days = await db.jobDay.findMany({
    where: {
      providerProfileId,
      startsAt: { gte: windowStart, lt: windowEnd },
      booking: { status: { not: "cancelled" } },
    },
    select: {
      startsAt: true,
      estimatedDurationMin: true,
      booking: { select: { status: true, holdExpiresAt: true } },
    },
  });
  return jobDaysToSlotConflictRows(days);
}
