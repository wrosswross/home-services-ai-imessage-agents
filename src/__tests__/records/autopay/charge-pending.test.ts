import { describe, expect, it } from "vitest";

import {
  AUTOPAY_PENDING_SEND_MESSAGE,
  autopayDeclinedAt,
  isAutopayAttemptStuck,
  isAutopayChargePending,
  autopayConfirmingCode,
  isAutopayChargeUnconfirmed,
  isAutopayWaitingToRetry,
} from "@/records/lib/autopay/charge-pending";

describe("isAutopayChargePending", () => {
  it("is true while the saved card is queued or being charged", () => {
    expect(isAutopayChargePending({ status: "draft", autopayStatus: "scheduled" })).toBe(true);
    expect(isAutopayChargePending({ status: "sent", autopayStatus: "processing" })).toBe(true);
  });

  it("is false once paid or cancelled, or when no charge is coming", () => {
    expect(isAutopayChargePending({ status: "paid", autopayStatus: "scheduled" })).toBe(false);
    expect(
      isAutopayChargePending({ status: "sent", paidAt: new Date(), autopayStatus: "processing" }),
    ).toBe(false);
    expect(isAutopayChargePending({ status: "cancelled", autopayStatus: "scheduled" })).toBe(false);
    for (const autopayStatus of ["none", "failed", "needs_action", "succeeded", null]) {
      expect(isAutopayChargePending({ status: "sent", autopayStatus })).toBe(false);
    }
  });

  it("owner copy has no em dash", () => {
    expect(AUTOPAY_PENDING_SEND_MESSAGE).not.toContain("—");
  });
});

describe("isAutopayAttemptStuck", () => {
  const now = new Date("2026-11-29T15:00:00Z");
  const base = {
    autopayStatus: "scheduled",
    autopayNextAttemptAt: null,
    stripePaymentIntentId: null,
    createdAt: new Date("2026-11-29T14:37:15Z"),
  };

  it("a first attempt that never started 10 minutes after the invoice is stuck", () => {
    expect(isAutopayAttemptStuck(base, now)).toBe(true);
    expect(
      isAutopayAttemptStuck({ ...base, createdAt: new Date("2026-11-29T14:55:00Z") }, now),
    ).toBe(false);
  });

  it("a retry waiting for its slot, or a charge with Stripe, is not", () => {
    expect(
      isAutopayAttemptStuck(
        { ...base, autopayNextAttemptAt: new Date("2026-12-02T14:37:15Z") },
        now,
      ),
    ).toBe(false);
    expect(isAutopayAttemptStuck({ ...base, stripePaymentIntentId: "pi_1" }, now)).toBe(false);
    expect(isAutopayAttemptStuck({ ...base, autopayStatus: "processing" }, now)).toBe(false);
  });
});

// After a soft decline the next try waits days for its slot. That
// visit is payable (send, Pay, reminder); only queued or in-progress block.
describe("waiting to retry after a decline", () => {
  const now = new Date("2026-11-28T12:00:00Z");
  const waiting = {
    status: "draft",
    paidAt: null,
    autopayStatus: "scheduled",
    autopayAttemptCount: 1,
    autopayLastDeclineCode: "insufficient_funds",
    autopayNextAttemptAt: new Date("2026-11-30T15:00:00Z"),
  };

  it("is waiting, not pending, while the retry slot is ahead", () => {
    expect(isAutopayWaitingToRetry(waiting, now)).toBe(true);
    expect(isAutopayChargePending(waiting, now)).toBe(false);
    // Dates from JSON (the comms row, the drawer) read the same.
    expect(
      isAutopayWaitingToRetry({ ...waiting, autopayNextAttemptAt: "2026-11-30T15:00:00Z" }, now),
    ).toBe(true);
  });

  it("is being charged again once the slot is due, or moved to now", () => {
    const due = { ...waiting, autopayNextAttemptAt: new Date(now.getTime() + 30_000) };
    expect(isAutopayWaitingToRetry(due, now)).toBe(false);
    expect(isAutopayChargePending(due, now)).toBe(true);
    const chargeNow = { ...waiting, autopayNextAttemptAt: now };
    expect(isAutopayChargePending(chargeNow, now)).toBe(true);
  });

  it("needs an earlier attempt and its decline: a first queued attempt is pending", () => {
    expect(isAutopayWaitingToRetry({ ...waiting, autopayAttemptCount: 0 }, now)).toBe(false);
    expect(isAutopayWaitingToRetry({ ...waiting, autopayLastDeclineCode: null }, now)).toBe(false);
    expect(isAutopayChargePending({ ...waiting, autopayLastDeclineCode: null }, now)).toBe(true);
    // Fields left out read as pending (the safe side).
    expect(isAutopayChargePending({ status: "draft", autopayStatus: "scheduled" }, now)).toBe(true);
  });

  it("is neither once paid", () => {
    const paid = { ...waiting, status: "paid", paidAt: now };
    expect(isAutopayWaitingToRetry(paid, now)).toBe(false);
    expect(isAutopayChargePending(paid, now)).toBe(false);
  });
});

describe("autopayDeclinedAt", () => {
  const createdAt = new Date("2026-11-27T15:00:00Z");

  it("is the declined try's slot when it ran on schedule", () => {
    expect(
      autopayDeclinedAt({
        createdAt,
        updatedAt: new Date("2026-11-27T15:00:05Z"),
        autopayAttemptCount: 1,
      }),
    ).toEqual(createdAt);
    // A later write (a send) doesn't move it.
    expect(
      autopayDeclinedAt({
        createdAt,
        updatedAt: new Date("2026-12-01T09:00:00Z"),
        autopayAttemptCount: 2,
      }),
    ).toEqual(new Date("2026-11-30T15:00:00Z"));
  });

  it("is the decline's write when the try ran early (Charge now)", () => {
    expect(
      autopayDeclinedAt({
        createdAt,
        updatedAt: new Date("2026-11-28T10:00:02Z"),
        autopayAttemptCount: 2,
      }),
    ).toEqual(new Date("2026-11-28T10:00:02Z"));
  });
});

describe("isAutopayChargeUnconfirmed", () => {
  const now = new Date("2026-11-29T15:00:00Z");
  const held = {
    status: "draft",
    autopayStatus: "processing",
    stripePaymentIntentId: null,
    autopayNextAttemptAt: new Date("2026-11-28T14:00:00Z"),
  };

  it("is a claim a day old with no PaymentIntent (the lookup failed)", () => {
    expect(isAutopayChargeUnconfirmed(held, now)).toBe(true);
    expect(isAutopayChargeUnconfirmed({ ...held, autopayNextAttemptAt: null }, now)).toBe(true);
  });

  it("is not a fresh claim, a charge Stripe has, or a paid invoice", () => {
    expect(
      isAutopayChargeUnconfirmed(
        { ...held, autopayNextAttemptAt: new Date("2026-11-29T14:58:00Z") },
        now,
      ),
    ).toBe(false);
    expect(isAutopayChargeUnconfirmed({ ...held, stripePaymentIntentId: "pi_1" }, now)).toBe(false);
    expect(isAutopayChargeUnconfirmed({ ...held, status: "paid" }, now)).toBe(false);
  });
  it("is a fresh claim whose charge run gave up (marked unconfirmed)", () => {
    const fresh = { ...held, autopayNextAttemptAt: new Date("2026-11-29T14:50:00Z") };
    expect(
      isAutopayChargeUnconfirmed({ ...fresh, autopayLastDeclineCode: "village_unconfirmed" }, now),
    ).toBe(true);
  });

  it("is not while the owner's Charge card is queued, unless that run never starts", () => {
    const fresh = { ...held, autopayNextAttemptAt: new Date("2026-11-29T14:50:00Z") };
    const queuedAt = (ms: number) => ({
      ...fresh,
      autopayLastDeclineCode: autopayConfirmingCode(new Date(now.getTime() - ms)),
    });
    expect(isAutopayChargeUnconfirmed(queuedAt(60_000), now)).toBe(false);
    // Even on a day-old claim: the queued run is charging it.
    expect(
      isAutopayChargeUnconfirmed({ ...queuedAt(60_000), autopayNextAttemptAt: null }, now),
    ).toBe(false);
    expect(isAutopayChargeUnconfirmed(queuedAt(11 * 60_000), now)).toBe(true);
  });
});
