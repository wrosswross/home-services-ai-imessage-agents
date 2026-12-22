// Pure helpers for the Resy-style booking hold model (spec: a `requested`
// booking holds a slot until the provider confirms or a TTL auto-releases
// it). Kept dependency-free (no Prisma import) so they're trivial to unit
// test and safe to call from both server routes and background jobs.

import { HOLD_MAX_TTL_MS } from "@/records/lib/booking/config";

/**
 * When an unconfirmed hold on `scheduledAt` should auto-release: the earlier
 * of (now + 24h) and the slot's own start time. If the slot already starts at
 * or before `now`, the hold is immediately expired (returns `now`).
 */
export function computeHoldExpiry(scheduledAt: Date, now: Date = new Date()): Date {
  if (scheduledAt.getTime() <= now.getTime()) {
    return now;
  }
  return new Date(Math.min(now.getTime() + HOLD_MAX_TTL_MS, scheduledAt.getTime()));
}

/** True if the half-open interval [aStart, aEnd) overlaps [bStart, bEnd). */
export function intervalsOverlap(
  aStart: number,
  aEnd: number,
  bStart: number,
  bEnd: number,
): boolean {
  return aStart < bEnd && bStart < aEnd;
}

/** Minimal shape of a booking row needed to decide slot conflicts. */
export type SlotConflictRow = {
  scheduledAt: Date;
  estimatedDurationMin: number | null;
  status: string;
  holdExpiresAt: Date | null;
};

/**
 * True if this booking should currently block a slot. Cancelled bookings
 * never block. A `requested` hold blocks only while its TTL hasn't lapsed ,
 * an expired-but-not-yet-cleaned-up hold must NOT block a new request.
 */
export function isActiveBlocker(row: SlotConflictRow, now: Date = new Date()): boolean {
  if (row.status === "cancelled") return false;
  const isExpiredHold =
    row.status === "requested" && row.holdExpiresAt !== null && row.holdExpiresAt < now;
  return !isExpiredHold;
}

/**
 * True if any currently-active booking in `rows` overlaps the requested
 * [start, end) window. Rows without an explicit duration fall back to 60
 * minutes, matching the estimate used elsewhere when none is set.
 */
export function slotIsTaken(
  rows: SlotConflictRow[],
  start: Date,
  end: Date,
  now: Date = new Date(),
): boolean {
  const startMs = start.getTime();
  const endMs = end.getTime();
  return rows.some((row) => {
    if (!isActiveBlocker(row, now)) return false;
    const rowStartMs = row.scheduledAt.getTime();
    const durationMin = row.estimatedDurationMin ?? 60;
    const rowEndMs = rowStartMs + durationMin * 60 * 1000;
    return intervalsOverlap(startMs, endMs, rowStartMs, rowEndMs);
  });
}
