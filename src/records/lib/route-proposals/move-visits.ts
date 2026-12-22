// Move a plan's visits to another day, from one visit on.
//
// A route move is lasting when the visit being moved sits where the plan put
// it (its generated slot, plus any earlier route offset): the plan's day
// offset is set to how far that visit now sits from its slot, and each later
// visit still on its own generated position (flexible, one job day, no
// reschedule waiting) moves to its slot plus the same offset. The recurrence
// generator puts new visits there too. A visit the owner or customer already
// moved by hand is a one-week move: only that visit moves and the plan keeps
// its offset.
//
// The offset is stored raw (+5 stays +5): visits on the calendar move by the
// same raw days, so the generator and the calendar always agree.
//
// Days move through updateJobDay so Booking.scheduledAt stays the mirror of
// its first JobDay and stale clock prompts are cancelled. (bulk-shift only
// rewrites Booking.scheduledAt, which leaves the calendar's JobDay behind.)

import type { Prisma } from "@/records/db/client";

import { nextOccurrence } from "@/records/inngest/functions/recurrence-generator";
import { updateJobDay } from "@/records/lib/jobs/job-days";
import { shiftScheduledAtByDays } from "@/records/lib/service-agreements/bulk-shift";
import { resolveProviderTimeZone } from "@/records/lib/service-agreements/timezone";

import { dateKey, daysBetween } from "./week-window";

type TxClient = Prisma.TransactionClient;

export type MovedVisit = { bookingId: string; from: Date; to: Date };

export type MoveResult = {
  moved: MovedVisit[];
  /** True when the plan's offset changed (the move is lasting). */
  lasting: boolean;
};

type Slotted = { id: string; scheduledAt: Date; routeSlotAt: Date | null };

async function moveBooking(
  tx: TxClient,
  booking: Slotted,
  to: Date,
  slot: Date | null,
): Promise<void> {
  const deltaMs = to.getTime() - booking.scheduledAt.getTime();
  if (deltaMs === 0) return;
  const days = await tx.jobDay.findMany({
    where: { bookingId: booking.id },
    select: { id: true, startsAt: true },
  });
  if (days.length === 0) {
    await tx.booking.update({ where: { id: booking.id }, data: { scheduledAt: to } });
  } else {
    for (const day of days) {
      await updateJobDay(tx, {
        jobDayId: day.id,
        startsAt: new Date(day.startsAt.getTime() + deltaMs),
      });
    }
  }
  // A lasting move records the slot the visit was made for, so the generator
  // treats it as taken. A one-week move leaves the booking's slot alone.
  if (slot && booking.routeSlotAt?.getTime() !== slot.getTime()) {
    await tx.booking.update({ where: { id: booking.id }, data: { routeSlotAt: slot } });
  }
}

/**
 * The plan's generated slots, stepped the way the recurrence generator steps
 * them: from the rule's first booking (its slot when the route moved it).
 */
export function slotChecker(input: {
  anchor: Date;
  frequency: string;
  interval: number;
  timeZone: string;
}): (date: Date) => boolean {
  const seen = new Set<number>();
  let cursor = new Date(input.anchor);
  seen.add(cursor.getTime());
  return (date: Date) => {
    for (let i = 0; i < 2000 && cursor.getTime() < date.getTime(); i++) {
      cursor = nextOccurrence(cursor, input.frequency, input.interval, input.timeZone);
      seen.add(cursor.getTime());
    }
    return seen.has(date.getTime());
  };
}

/** Where the plan put this visit: its slot plus the plan's current offset. Null if moved by hand. */
function generatedSlot(b: Slotted, offset: number, isSlot: (d: Date) => boolean): Date | null {
  const slot = b.routeSlotAt ?? b.scheduledAt;
  if (!isSlot(slot)) return null;
  const expected = b.routeSlotAt ? shiftScheduledAtByDays(slot, offset) : slot;
  return expected.getTime() === b.scheduledAt.getTime() ? slot : null;
}

/**
 * Put `bookingId` at `firstTo`. When that visit sits where the plan put it,
 * the move is lasting: the plan's offset becomes the visit's distance from
 * its slot and the later visits on their generated positions follow. Later
 * visits that would land before `minDate` stay put.
 */
export async function movePlanVisitsFrom(
  tx: TxClient,
  input: {
    providerProfileId: string;
    serviceAgreementId: string;
    bookingId: string;
    firstTo: Date;
    minDate: string;
  },
): Promise<MoveResult> {
  const first = await tx.booking.findFirst({
    where: {
      id: input.bookingId,
      providerProfileId: input.providerProfileId,
      serviceAgreementId: input.serviceAgreementId,
    },
    select: { id: true, scheduledAt: true, routeSlotAt: true },
  });
  if (!first) return { moved: [], lasting: false };
  const agreement = await tx.serviceAgreement.findUnique({
    where: { id: input.serviceAgreementId },
    select: {
      routeDayOffset: true,
      providerProfile: { select: { timezone: true } },
      recurrenceRule: {
        select: {
          frequency: true,
          interval: true,
          bookings: {
            orderBy: { scheduledAt: "asc" },
            take: 1,
            select: { scheduledAt: true, routeSlotAt: true },
          },
        },
      },
    },
  });
  const anchor = agreement?.recurrenceRule.bookings[0];
  const isSlot = anchor
    ? slotChecker({
        anchor: anchor.routeSlotAt ?? anchor.scheduledAt,
        frequency: agreement!.recurrenceRule.frequency,
        interval: agreement!.recurrenceRule.interval,
        timeZone: resolveProviderTimeZone(agreement!.providerProfile.timezone),
      })
    : () => false;
  const oldOffset = agreement?.routeDayOffset ?? 0;
  const firstSlot = generatedSlot(first, oldOffset, isSlot);

  const moved: MovedVisit[] = [];
  if (dateKey(input.firstTo) >= input.minDate) {
    await moveBooking(tx, first, input.firstTo, firstSlot);
    moved.push({ bookingId: first.id, from: first.scheduledAt, to: input.firstTo });
  }
  // Moved by hand already: this week only.
  if (!firstSlot) return { moved, lasting: false };

  const offset = daysBetween(firstSlot, input.firstTo);
  if (offset === oldOffset) return { moved, lasting: false };

  const later = await tx.booking.findMany({
    where: {
      providerProfileId: input.providerProfileId,
      serviceAgreementId: input.serviceAgreementId,
      status: "accepted",
      scheduledAt: { gt: first.scheduledAt },
      id: { not: first.id },
      OR: [{ rescheduleStatus: null }, { rescheduleStatus: { not: "pending" } }],
    },
    select: {
      id: true,
      scheduledAt: true,
      routeSlotAt: true,
      jobDays: { select: { timeLock: true } },
    },
    orderBy: { scheduledAt: "asc" },
  });
  for (const b of later) {
    if (b.jobDays.length > 1 || b.jobDays.some((d) => d.timeLock !== "flexible")) continue;
    const slot = generatedSlot(b, oldOffset, isSlot);
    if (!slot) continue;
    // Its slot is inside the plan (the generator made it), so it stays a plan
    // visit even when the moved day passes the end date or season end; the
    // generator decides new visits on the slot the same way.
    const to = shiftScheduledAtByDays(slot, offset);
    if (dateKey(to) < input.minDate) continue;
    await moveBooking(tx, b, to, slot);
    moved.push({ bookingId: b.id, from: b.scheduledAt, to });
  }

  await tx.serviceAgreement.update({
    where: { id: input.serviceAgreementId },
    data: { routeDayOffset: offset },
  });
  return { moved, lasting: true };
}
