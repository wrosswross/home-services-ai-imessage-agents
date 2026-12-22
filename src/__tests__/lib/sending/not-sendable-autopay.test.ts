import { describe, expect, it } from "vitest";

import { isAutopayChargePending, isAutopayWaitingToRetry } from "@/lib/sending/not-sendable";

// After a soft decline the next try waits days for its slot. That
// visit is payable (send, pay link, reminder); only queued or in-progress
// charges block. Same rule as Village's charge-pending.ts.
describe("autopay waiting to retry after a decline", () => {
  const now = new Date("2026-11-28T12:00:00Z");
  const waiting = {
    status: "draft",
    paid_at: null,
    autopay_status: "scheduled",
    autopay_attempt_count: 1,
    autopay_next_attempt_at: new Date("2026-11-30T15:00:00Z"),
    autopay_last_decline_code: "insufficient_funds",
  };

  it("is payable while the retry slot is ahead", () => {
    expect(isAutopayWaitingToRetry(waiting, now)).toBe(true);
    expect(isAutopayChargePending(waiting, now)).toBe(false);
  });

  it("is being charged again once the slot is due or moved to now", () => {
    const due = { ...waiting, autopay_next_attempt_at: new Date(now.getTime() + 30_000) };
    expect(isAutopayChargePending(due, now)).toBe(true);
    expect(isAutopayChargePending({ ...waiting, autopay_next_attempt_at: now }, now)).toBe(true);
  });

  it("a first queued attempt, or one in progress, still blocks", () => {
    expect(
      isAutopayChargePending(
        { ...waiting, autopay_attempt_count: 0, autopay_last_decline_code: null },
        now,
      ),
    ).toBe(true);
    expect(isAutopayChargePending({ ...waiting, autopay_status: "processing" }, now)).toBe(true);
  });

  it("a paid invoice is neither", () => {
    const paid = { ...waiting, status: "paid", paid_at: now };
    expect(isAutopayWaitingToRetry(paid, now)).toBe(false);
    expect(isAutopayChargePending(paid, now)).toBe(false);
  });
});
