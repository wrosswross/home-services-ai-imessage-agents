import type { Prisma, PrismaClient } from "@/records/db/client";

type StartWriteClient = PrismaClient | Prisma.TransactionClient;

const TERMINAL_STATUSES = new Set([
  "completed",
  "confirmed",
  "paid_out",
  "cancelled",
  "disputed",
]);

export function isTerminalBookingStatus(status: string): boolean {
  return TERMINAL_STATUSES.has(status);
}

/** Skip when already running or closed so clock_in stays idempotent. */
export function shouldPersistBookingStart(status: string): boolean {
  return status !== "in_progress" && !isTerminalBookingStatus(status);
}

export type PersistBookingStartInput = {
  bookingId: string;
  currentStartedAt: Date | null;
  jobDayId?: string | null;
  now: Date;
};

/**
 * Shared booking + JobDay "started" write used by lifecycle start and
 * clock_in so the two paths cannot drift. Idempotent: keeps the first
 * startedAt if the booking was already started.
 */
export async function persistBookingStart(
  client: StartWriteClient,
  input: PersistBookingStartInput,
): Promise<{ status: string; startedAt: Date | null }> {
  const startedAt = input.currentStartedAt ?? input.now;
  const updated = await client.booking.update({
    where: { id: input.bookingId },
    data: {
      status: "in_progress",
      startedAt,
    },
    select: { status: true, startedAt: true },
  });

  const dayId =
    input.jobDayId ??
    (
      await client.jobDay.findFirst({
        where: { bookingId: input.bookingId, status: { not: "completed" } },
        orderBy: [{ startsAt: "asc" }, { sortOrder: "asc" }],
        select: { id: true },
      })
    )?.id;

  if (dayId) {
    await client.jobDay.update({
      where: { id: dayId },
      data: {
        status: "in_progress",
        startedAt,
      },
    });
  }

  return { status: updated.status, startedAt: updated.startedAt };
}
