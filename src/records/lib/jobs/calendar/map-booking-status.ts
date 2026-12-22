import type { CalendarStatus } from "./calendar-types";

/** Input shape: plain strings matching the /api/jobs response fields */
export interface BookingStatusInput {
  status: string; // BookingStatus enum value as string
  etaStatus?: string | null;
  dispatchStatus?: string | null;
}

/**
 * Maps a booking's raw status fields to a CalendarStatus.
 * Travel (ETA / en_route) yields to work: in_progress is Working, not On the way.
 * Returns null for statuses that should not be rendered on the calendar
 * (cancelled, disputed).
 */
export function mapBookingStatus(input: BookingStatusInput): CalendarStatus | null {
  const { status, etaStatus, dispatchStatus } = input;

  // Cancelled and disputed bookings are never shown on the calendar
  if (status === "cancelled" || status === "disputed") return null;

  // Done: final/closed states
  if (status === "completed" || status === "confirmed" || status === "paid_out") {
    return "done";
  }

  // Work has started: drop the travel chip even if etaStatus is still set.
  if (status === "in_progress") {
    return "working";
  }

  // Travel only while work has not started.
  if (
    etaStatus === "on_my_way" ||
    etaStatus === "running_late" ||
    dispatchStatus === "en_route"
  ) {
    return "on_the_way";
  }

  // Quote: estimate visit not yet converted
  if (status === "quote") {
    return "quote";
  }

  // Pending hold: provider hasn't accepted/declined yet. Distinct from
  // "scheduled" so the calendar visually flags it as awaiting a response
  // (see STATUS_LABELS.requested / STATUS_COLORS.requested in
  // src/lib/booking/transitions.ts for the source-of-truth label/colors).
  if (status === "requested") {
    return "requested";
  }

  // Default: accepted, escrow_funded: job is scheduled and confirmed
  return "scheduled";
}
