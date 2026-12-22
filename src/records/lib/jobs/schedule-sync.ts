// Record-keeping that follows a job's time change: crew dispatch times and the
// owner's schedule cards. Shared by PATCH /api/jobs/[id] and the internal
// comms jobs route. Neither function contacts a customer.
import { crewExpenseNotes } from "@/records/lib/crew/expense";
import { prisma } from "@/records/lib/prisma";

export function scheduleCardWhere(providerProfileId: string, bookingId: string) {
  return {
    providerProfileId,
    kind: "schedule",
    systemPayload: { path: ["bookingId"], equals: bookingId },
  };
}

function formatScheduleCardBody(date: Date) {
  return `Scheduled · ${new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: true,
    timeZone: "UTC",
  }).format(date)}`;
}

/**
 * CrewDispatch.scheduledAt is snapshotted at assign time. A booking-level
 * reschedule that only updates Booking + primary JobDay leaves crew tokens,
 * pay expense dates, and crew-facing times stale. Mirror the primary-day move
 * onto dispatches for that day (and legacy rows with no jobDayId).
 */
export async function syncCrewDispatchSchedules(
  bookingId: string,
  providerProfileId: string,
  scheduledAt: Date,
): Promise<void> {
  const earliest = await prisma.jobDay.findFirst({
    where: { bookingId },
    orderBy: [{ startsAt: "asc" }, { sortOrder: "asc" }],
    select: { id: true },
  });

  const dispatches = await prisma.crewDispatch.findMany({
    where: earliest
      ? { bookingId, OR: [{ jobDayId: earliest.id }, { jobDayId: null }] }
      : { bookingId },
    select: { id: true },
  });
  if (dispatches.length === 0) return;

  const dispatchIds = dispatches.map((d) => d.id);
  await prisma.crewDispatch.updateMany({
    where: { id: { in: dispatchIds } },
    data: { scheduledAt },
  });

  await prisma.jobExpense.updateMany({
    where: {
      providerProfileId,
      bookingId,
      category: "crew",
      source: "auto_seeded",
      notes: { in: dispatchIds.map((id) => crewExpenseNotes(id)) },
    },
    data: { expenseDate: scheduledAt },
  });
}

/** Rewrite the owner's "Scheduled · ..." thread cards for a moved job. */
export async function refreshScheduleCards(input: {
  bookingId: string;
  providerProfileId: string;
  scheduledAt: Date;
  status: string;
  estimatedDurationMin: number | null;
}): Promise<void> {
  const existingCards = await prisma.smsMessage.findMany({
    where: scheduleCardWhere(input.providerProfileId, input.bookingId),
    select: { id: true, systemPayload: true },
  });
  for (const card of existingCards) {
    const prevPayload =
      card.systemPayload &&
      typeof card.systemPayload === "object" &&
      !Array.isArray(card.systemPayload)
        ? (card.systemPayload as Record<string, unknown>)
        : {};
    await prisma.smsMessage.update({
      where: { id: card.id },
      data: {
        body: formatScheduleCardBody(input.scheduledAt),
        systemPayload: {
          ...prevPayload,
          bookingId: input.bookingId,
          status: input.status,
          scheduledAt: input.scheduledAt.toISOString(),
          estimatedDurationMin: input.estimatedDurationMin,
        },
      },
    });
  }
}
