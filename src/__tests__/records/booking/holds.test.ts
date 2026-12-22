import { describe, expect, it } from "vitest";
import {
  computeHoldExpiry,
  intervalsOverlap,
  isActiveBlocker,
  slotIsTaken,
  type SlotConflictRow,
} from "@/records/lib/booking/holds";
import { jobDaysToSlotConflictRows } from "@/records/lib/jobs/job-days";

describe("computeHoldExpiry", () => {
  const now = new Date("2026-07-01T00:00:00Z");

  it("returns now + 24h when the slot is more than 24h away", () => {
    const slot = new Date("2026-07-10T00:00:00Z");
    expect(computeHoldExpiry(slot, now).toISOString()).toBe(
      new Date(now.getTime() + 24 * 60 * 60 * 1000).toISOString(),
    );
  });

  it("returns the slot start when the slot is less than 24h away", () => {
    const slot = new Date("2026-07-01T10:00:00Z"); // 10h away
    expect(computeHoldExpiry(slot, now).toISOString()).toBe(slot.toISOString());
  });

  it("returns now when the slot is already in the past", () => {
    const slot = new Date("2026-06-30T00:00:00Z");
    expect(computeHoldExpiry(slot, now).toISOString()).toBe(now.toISOString());
  });

  it("returns now when the slot starts exactly at now", () => {
    const slot = new Date(now.getTime());
    expect(computeHoldExpiry(slot, now).toISOString()).toBe(now.toISOString());
  });
});

describe("intervalsOverlap", () => {
  it("returns true for overlapping intervals", () => {
    expect(intervalsOverlap(0, 10, 5, 15)).toBe(true);
  });

  it("returns false for touching edges (half-open interval semantics)", () => {
    expect(intervalsOverlap(0, 10, 10, 20)).toBe(false);
    expect(intervalsOverlap(10, 20, 0, 10)).toBe(false);
  });

  it("returns false for disjoint intervals", () => {
    expect(intervalsOverlap(0, 10, 20, 30)).toBe(false);
  });
});

describe("isActiveBlocker", () => {
  const now = new Date("2026-07-01T00:00:00Z");

  function row(overrides: Partial<SlotConflictRow>): SlotConflictRow {
    return {
      scheduledAt: new Date("2026-07-02T00:00:00Z"),
      estimatedDurationMin: 60,
      status: "accepted",
      holdExpiresAt: null,
      ...overrides,
    };
  }

  it("cancelled bookings never block", () => {
    expect(isActiveBlocker(row({ status: "cancelled" }), now)).toBe(false);
  });

  it("an active accepted booking blocks", () => {
    expect(isActiveBlocker(row({ status: "accepted" }), now)).toBe(true);
  });

  it("a requested hold with a future holdExpiresAt blocks", () => {
    expect(
      isActiveBlocker(
        row({
          status: "requested",
          holdExpiresAt: new Date(now.getTime() + 1000),
        }),
        now,
      ),
    ).toBe(true);
  });

  it("a requested hold with a past holdExpiresAt does not block (expired)", () => {
    expect(
      isActiveBlocker(
        row({
          status: "requested",
          holdExpiresAt: new Date(now.getTime() - 1000),
        }),
        now,
      ),
    ).toBe(false);
  });

  it("a requested hold with a null holdExpiresAt blocks", () => {
    expect(isActiveBlocker(row({ status: "requested", holdExpiresAt: null }), now)).toBe(true);
  });
});

describe("slotIsTaken", () => {
  const now = new Date("2026-07-01T00:00:00Z");

  it("is taken when an active booking overlaps the requested window", () => {
    const rows: SlotConflictRow[] = [
      {
        scheduledAt: new Date("2026-07-02T10:00:00Z"),
        estimatedDurationMin: 60,
        status: "accepted",
        holdExpiresAt: null,
      },
    ];
    const start = new Date("2026-07-02T10:30:00Z");
    const end = new Date("2026-07-02T11:30:00Z");
    expect(slotIsTaken(rows, start, end, now)).toBe(true);
  });

  it("is not taken when the only overlapper is an expired hold", () => {
    const rows: SlotConflictRow[] = [
      {
        scheduledAt: new Date("2026-07-02T10:00:00Z"),
        estimatedDurationMin: 60,
        status: "requested",
        holdExpiresAt: new Date(now.getTime() - 1000),
      },
    ];
    const start = new Date("2026-07-02T10:00:00Z");
    const end = new Date("2026-07-02T11:00:00Z");
    expect(slotIsTaken(rows, start, end, now)).toBe(false);
  });

  it("respects the 60-minute default duration when estimatedDurationMin is null", () => {
    const rows: SlotConflictRow[] = [
      {
        scheduledAt: new Date("2026-07-02T10:00:00Z"),
        estimatedDurationMin: null,
        status: "accepted",
        holdExpiresAt: null,
      },
    ];
    // Starts 45 min after the row's start; within the default 60-min window.
    const overlappingStart = new Date("2026-07-02T10:45:00Z");
    const overlappingEnd = new Date("2026-07-02T11:45:00Z");
    expect(slotIsTaken(rows, overlappingStart, overlappingEnd, now)).toBe(true);

    // Starts exactly at the default 60-min boundary; no overlap.
    const nonOverlappingStart = new Date("2026-07-02T11:00:00Z");
    const nonOverlappingEnd = new Date("2026-07-02T12:00:00Z");
    expect(slotIsTaken(rows, nonOverlappingStart, nonOverlappingEnd, now)).toBe(false);
  });

  it("blocks every day of a multi-day job when fed JobDay-derived rows", () => {
    const rows = jobDaysToSlotConflictRows([
      {
        startsAt: new Date("2026-07-10T09:00:00Z"),
        estimatedDurationMin: 60,
        booking: { status: "accepted", holdExpiresAt: null },
      },
      {
        startsAt: new Date("2026-07-11T09:00:00Z"),
        estimatedDurationMin: 60,
        booking: { status: "accepted", holdExpiresAt: null },
      },
      {
        startsAt: new Date("2026-07-12T09:00:00Z"),
        estimatedDurationMin: 60,
        booking: { status: "accepted", holdExpiresAt: null },
      },
    ]);

    // Day 2 of the multi-day job must still block a competing request.
    expect(
      slotIsTaken(rows, new Date("2026-07-11T09:00:00Z"), new Date("2026-07-11T10:00:00Z"), now),
    ).toBe(true);
    // A free day around the job is not blocked.
    expect(
      slotIsTaken(rows, new Date("2026-07-13T09:00:00Z"), new Date("2026-07-13T10:00:00Z"), now),
    ).toBe(false);
  });
});
