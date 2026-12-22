import { describe, expect, it } from "vitest";

import { syncedAgo, tallyMonth } from "@/records/lib/quickbooks/summary-totals";

const invoice = (id: string, totalCents: number, tipCents = 0, refundedCents = 0) => ({
  id,
  totalCents,
  tipCents,
  refundedCents,
});

describe("tallyMonth: collected next to sent", () => {
  it("ties to the cent when every payment and refund went", () => {
    const totals = tallyMonth({
      start: "2026-11-01",
      invoices: [invoice("a", 31_000), invoice("b", 24_000, 2_000, 4_000), invoice("c", 13_000)],
      paymentsSent: new Set(["a", "b", "c"]),
      refundLines: [{ id: "r1", invoiceId: "b", grossCents: -4_000 }],
      refundsSent: new Set(["r1"]),
    });
    expect(totals.collectedCents).toBe(31_000 + 26_000 - 4_000 + 13_000);
    expect(totals.sentCents).toBe(totals.collectedCents);
    expect(totals).toMatchObject({
      start: "2026-11-01",
      collectedPayments: 3,
      collectedRefunds: 1,
      sentPayments: 3,
      sentRefunds: 1,
    });
  });

  it("shows the gap for a payment that waits and a refund whose payout hasn't come", () => {
    const totals = tallyMonth({
      start: "2026-11-01",
      invoices: [invoice("a", 31_000), invoice("b", 24_000, 0, 4_000)],
      paymentsSent: new Set(["b"]),
      refundLines: [{ id: "r1", invoiceId: "b", grossCents: -4_000 }],
      refundsSent: new Set(),
    });
    expect(totals.collectedCents).toBe(51_000);
    expect(totals.sentCents).toBe(24_000);
    expect(totals.sentPayments).toBe(1);
    expect(totals.sentRefunds).toBe(0);
  });

  it("ignores refund lines for invoices paid in another month", () => {
    const totals = tallyMonth({
      start: "2026-11-01",
      invoices: [invoice("a", 10_000)],
      paymentsSent: new Set(["a"]),
      refundLines: [{ id: "r9", invoiceId: "older", grossCents: -2_500 }],
      refundsSent: new Set(["r9"]),
    });
    expect(totals.sentCents).toBe(10_000);
    expect(totals.sentRefunds).toBe(0);
  });

  it("is all zeros with nothing paid", () => {
    expect(
      tallyMonth({
        start: "2026-11-01",
        invoices: [],
        paymentsSent: new Set(),
        refundLines: [],
        refundsSent: new Set(),
      }),
    ).toEqual({
      start: "2026-11-01",
      collectedCents: 0,
      collectedPayments: 0,
      collectedRefunds: 0,
      sentCents: 0,
      sentPayments: 0,
      sentRefunds: 0,
    });
  });
});

describe("syncedAgo", () => {
  const now = new Date("2026-11-28T15:00:00Z");
  it("rounds down to minutes, hours and days", () => {
    expect(syncedAgo("2026-11-28T14:59:40Z", now)).toEqual({ unit: "now" });
    expect(syncedAgo("2026-11-28T14:58:00Z", now)).toEqual({ unit: "minutes", count: 2 });
    expect(syncedAgo("2026-11-28T12:30:00Z", now)).toEqual({ unit: "hours", count: 2 });
    expect(syncedAgo("2026-11-25T15:00:00Z", now)).toEqual({ unit: "days", count: 3 });
  });
  it("treats a clock a little ahead as just now", () => {
    expect(syncedAgo("2026-11-28T15:00:30Z", now)).toEqual({ unit: "now" });
  });
});
