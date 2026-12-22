export type JobState = "active" | "upcoming" | "completed";

export const COMPLETED_BOOKING_STATUSES = ["completed", "confirmed", "paid_out"] as const;

export type JobStateBooking = {
  status: string;
  scheduledAt: Date;
} | null;

export function computeJobState(booking: JobStateBooking, now: Date = new Date()): JobState {
  if (!booking || booking.status === "cancelled") return "active";
  if (booking.status === "in_progress") return "active";
  if ((COMPLETED_BOOKING_STATUSES as readonly string[]).includes(booking.status)) {
    return "completed";
  }
  if (booking.scheduledAt.getTime() > now.getTime()) return "upcoming";
  return "active";
}

export function pickRelevantBooking<T extends { status: string; scheduledAt: Date }>(
  bookings: T[] | null | undefined,
  now: Date = new Date(),
): T | null {
  if (!bookings || bookings.length === 0) return null;
  const live = bookings.filter((b) => b.status !== "cancelled");
  if (live.length === 0) return null;
  const inProgress = live.find((b) => b.status === "in_progress");
  if (inProgress) return inProgress;
  const upcoming = live
    .filter((b) => b.scheduledAt.getTime() > now.getTime())
    .sort((a, b) => a.scheduledAt.getTime() - b.scheduledAt.getTime());
  if (upcoming[0]) return upcoming[0];
  return [...live].sort((a, b) => b.scheduledAt.getTime() - a.scheduledAt.getTime())[0] ?? null;
}

export function hasActiveSchedule(
  bookings: { status: string; scheduledAt: Date }[] | null | undefined,
  now: Date = new Date(),
): boolean {
  if (!bookings) return false;
  return bookings.some((b) => {
    if (b.status === "cancelled") return false;
    if (b.status === "in_progress") return true;
    if ((COMPLETED_BOOKING_STATUSES as readonly string[]).includes(b.status)) {
      return false;
    }
    return b.scheduledAt.getTime() >= now.getTime();
  });
}
