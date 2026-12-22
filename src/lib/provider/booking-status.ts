// One reading of booking statuses for every comms card and job summary.
// `confirmed` is set after the job is done (the customer confirmed it), so it
// counts as done, never as an upcoming visit.

/** The visit happened. */
export const DONE_BOOKING_STATUSES: ReadonlySet<string> = new Set([
  "completed",
  "confirmed",
  "paid_out",
]);

/** Still to happen (or happening now). */
export const OPEN_BOOKING_STATUSES: ReadonlySet<string> = new Set([
  "requested",
  "accepted",
  "escrow_funded",
  "in_progress",
]);
