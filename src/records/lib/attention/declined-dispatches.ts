import { isActiveDispatchStatus } from "@/records/lib/crew/dispatch-status";

/**
 * Booking statuses where a declined dispatch can still need a replacement.
 * Terminal commercial states (completed, paid_out, cancelled, disputed)
 * and quote-only holds are not live crew work.
 */
export const LIVE_CREW_BOOKING_STATUSES = [
  "requested",
  "accepted",
  "escrow_funded",
  "in_progress",
  "confirmed",
] as const;

export type LiveCrewBookingStatus = (typeof LIVE_CREW_BOOKING_STATUSES)[number];

export type DeclinedDispatchRow = {
  id: string;
  bookingId: string | null;
  jobDayId: string | null;
  booking: { status: string } | null;
  jobDay: { bookingId: string; booking: { status: string } | null } | null;
};

export type ActiveDispatchRow = {
  id: string;
  bookingId: string | null;
  jobDayId: string | null;
  dispatchStatus: string;
};

export function isLiveCrewBookingStatus(status: string): boolean {
  return (LIVE_CREW_BOOKING_STATUSES as readonly string[]).includes(status);
}

export function liveBookingStatusForDeclined(row: DeclinedDispatchRow): string | null {
  if (row.booking?.status) return row.booking.status;
  if (row.jobDay?.booking?.status) return row.jobDay.booking.status;
  return null;
}

function bookingIdFor(row: DeclinedDispatchRow): string | null {
  return row.bookingId ?? row.jobDay?.bookingId ?? null;
}

/**
 * Keep a declined dispatch only when the job is still live and no active
 * replacement covers the same booking/job day. Standalone rows (no booking
 * and no job day) and active same-booking rows with a null jobDay are
 * omitted: replacement coverage is ambiguous, so we do not invent an action.
 */
export function selectActionableDeclinedDispatches<T extends DeclinedDispatchRow>(
  declined: readonly T[],
  active: readonly ActiveDispatchRow[],
): T[] {
  const liveActive = active.filter((row) => isActiveDispatchStatus(row.dispatchStatus));
  const activeJobDays = new Set(
    liveActive.map((row) => row.jobDayId).filter((id): id is string => Boolean(id)),
  );
  const activeBookings = new Set(
    liveActive.map((row) => row.bookingId).filter((id): id is string => Boolean(id)),
  );
  const activeBookingsWithUnknownDay = new Set(
    liveActive
      .filter((row) => row.bookingId && !row.jobDayId)
      .map((row) => row.bookingId as string),
  );

  return declined.filter((row) => {
    if (!row.bookingId && !row.jobDayId) return false;

    const status = liveBookingStatusForDeclined(row);
    if (!status || !isLiveCrewBookingStatus(status)) return false;

    const bookingId = bookingIdFor(row);

    if (row.jobDayId) {
      if (activeJobDays.has(row.jobDayId)) return false;
      // Same booking, job day unknown: cannot prove the replacement covers this day.
      if (bookingId && activeBookingsWithUnknownDay.has(bookingId)) return false;
      return true;
    }

    if (bookingId && activeBookings.has(bookingId)) return false;
    return true;
  });
}
