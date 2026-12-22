import { describe, expect, it } from "vitest";
import { computeJobState, pickRelevantBooking } from "@/records/lib/inbox/job-state";

const NOW = new Date("2026-05-18T12:00:00.000Z");
const FUTURE = new Date("2026-05-25T12:00:00.000Z");
const PAST = new Date("2026-05-10T12:00:00.000Z");

describe("computeJobState", () => {
  it("no linked booking → active (spec default)", () => {
    expect(computeJobState(null, NOW)).toBe("active");
  });

  it("in-progress booking → active", () => {
    expect(computeJobState({ status: "in_progress", scheduledAt: PAST }, NOW)).toBe("active");
  });

  it("future scheduledAt → upcoming", () => {
    expect(computeJobState({ status: "accepted", scheduledAt: FUTURE }, NOW)).toBe("upcoming");
  });

  it("completed booking → completed", () => {
    expect(computeJobState({ status: "completed", scheduledAt: PAST }, NOW)).toBe("completed");
  });

  it("confirmed / paid_out also read as completed", () => {
    expect(computeJobState({ status: "confirmed", scheduledAt: PAST }, NOW)).toBe("completed");
    expect(computeJobState({ status: "paid_out", scheduledAt: PAST }, NOW)).toBe("completed");
  });

  it("cancelled booking falls back to active (no stale state)", () => {
    expect(computeJobState({ status: "cancelled", scheduledAt: FUTURE }, NOW)).toBe("active");
  });

  it("accepted but past scheduledAt → active (not upcoming)", () => {
    expect(computeJobState({ status: "accepted", scheduledAt: PAST }, NOW)).toBe("active");
  });
});

describe("pickRelevantBooking (multi-booking threads)", () => {
  it("returns null for no bookings / all cancelled", () => {
    expect(pickRelevantBooking([], NOW)).toBeNull();
    expect(pickRelevantBooking([{ status: "cancelled", scheduledAt: FUTURE }], NOW)).toBeNull();
  });

  it("prefers an in-progress job over an upcoming one", () => {
    const picked = pickRelevantBooking(
      [
        { status: "accepted", scheduledAt: FUTURE },
        { status: "in_progress", scheduledAt: PAST },
      ],
      NOW,
    );
    expect(picked?.status).toBe("in_progress");
  });

  it("prefers the soonest upcoming when none in progress", () => {
    const soon = new Date("2026-05-20T12:00:00.000Z");
    const later = new Date("2026-06-01T12:00:00.000Z");
    const picked = pickRelevantBooking(
      [
        { status: "accepted", scheduledAt: later },
        { status: "accepted", scheduledAt: soon },
      ],
      NOW,
    );
    expect(picked?.scheduledAt).toBe(soon);
  });

  it("falls back to most recent when only past bookings", () => {
    const old = new Date("2026-01-01T12:00:00.000Z");
    const picked = pickRelevantBooking(
      [
        { status: "completed", scheduledAt: old },
        { status: "completed", scheduledAt: PAST },
      ],
      NOW,
    );
    expect(picked?.scheduledAt).toBe(PAST);
  });

  it("end-to-end: recurring thread with a future visit reads as upcoming", () => {
    const bookings = [
      { status: "completed", scheduledAt: PAST },
      { status: "accepted", scheduledAt: FUTURE },
    ];
    expect(computeJobState(pickRelevantBooking(bookings, NOW), NOW)).toBe("upcoming");
  });
});
