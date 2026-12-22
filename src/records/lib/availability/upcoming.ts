import { prisma } from "@/records/lib/prisma";

export type AvailabilitySlot = { startTime: string; endTime: string };
export type AvailabilityDay = { date: string; slots: AvailabilitySlot[] };

function toTimeString(date: Date): string {
  return date.toISOString().slice(11, 16);
}

function addDays(date: Date, n: number): Date {
  const next = new Date(date);
  next.setUTCDate(next.getUTCDate() + n);
  return next;
}

/**
 * Open (or all, with includeBooked) availability windows per day. Dates, times
 * and booking scheduledAt are all provider wall-clock digits in UTC fields
 * (see src/lib/calendar/wall-clock.ts), so they compare directly.
 */
export async function loadUpcomingAvailability(input: {
  providerProfileId: string;
  start: Date;
  days: number;
  includeBooked?: boolean;
}): Promise<AvailabilityDay[]> {
  const { providerProfileId, start, days, includeBooked = false } = input;
  const rangeEnd = addDays(start, days);
  const [weekly, overrides, bookings] = await Promise.all([
    prisma.availability.findMany({
      where: { providerProfileId, isActive: true },
      orderBy: [{ dayOfWeek: "asc" }, { startTime: "asc" }],
    }),
    prisma.availabilityOverride.findMany({
      where: {
        providerProfileId,
        date: {
          gte: start,
          lt: rangeEnd,
        },
      },
    }),
    prisma.booking.findMany({
      where: {
        providerProfileId,
        status: { not: "cancelled" },
        scheduledAt: { gte: start, lt: rangeEnd },
      },
      select: { scheduledAt: true, estimatedDurationMin: true },
    }),
  ]);

  const overrideByDate = new Map(overrides.map((o) => [o.date.toISOString().slice(0, 10), o]));

  const bookedRanges = bookings.map((b) => {
    const startMs = b.scheduledAt.getTime();
    return { start: startMs, end: startMs + (b.estimatedDurationMin ?? 60) * 60_000 };
  });

  function isBooked(isoDate: string, startTime: string, endTime: string): boolean {
    const slotStart = Date.parse(`${isoDate}T${startTime}:00Z`);
    const slotEnd = Date.parse(`${isoDate}T${endTime}:00Z`);
    return bookedRanges.some((r) => r.start < slotEnd && r.end > slotStart);
  }

  const result: AvailabilityDay[] = [];

  for (let i = 0; i < days; i++) {
    const day = addDays(start, i);
    const isoDate = day.toISOString().slice(0, 10);

    const dayDateRows = weekly.filter(
      (w) => w.date && w.date.toISOString().slice(0, 10) === isoDate,
    );

    let slots: AvailabilitySlot[];
    if (dayDateRows.length > 0) {
      slots = dayDateRows.map((w) => ({
        startTime: toTimeString(w.startTime),
        endTime: toTimeString(w.endTime),
      }));
    } else {
      const override = overrideByDate.get(isoDate);
      if (override?.isBlocked) {
        result.push({ date: isoDate, slots: [] });
        continue;
      }
      if (override?.startTime && override?.endTime) {
        slots = [
          {
            startTime: toTimeString(override.startTime),
            endTime: toTimeString(override.endTime),
          },
        ];
      } else {
        slots = weekly
          .filter((w) => !w.date && w.dayOfWeek === day.getUTCDay())
          .map((w) => ({
            startTime: toTimeString(w.startTime),
            endTime: toTimeString(w.endTime),
          }));
      }
    }

    if (!includeBooked) {
      slots = slots.filter((s) => !isBooked(isoDate, s.startTime, s.endTime));
    }

    result.push({ date: isoDate, slots });
  }

  return result;
}
