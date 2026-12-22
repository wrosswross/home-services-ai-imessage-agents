import { describe, expect, it } from "vitest";

import { invoiceDisplayStatus, invoiceRefundState } from "@/records/lib/invoices/refund-state";

describe("invoiceRefundState", () => {
  it("is none with nothing refunded", () => {
    expect(invoiceRefundState({ totalCents: 100, tipCents: 0, refundedCents: 0 })).toBe("none");
    expect(invoiceRefundState({ totalCents: 100 })).toBe("none");
  });

  it("is full when everything charged went back (VLG-0039: $1 paid, $1 refunded)", () => {
    expect(invoiceRefundState({ totalCents: 100, tipCents: 0, refundedCents: 100 })).toBe("full");
  });

  it("counts the tip as charged, so refunding only the total is partial", () => {
    expect(invoiceRefundState({ totalCents: 100, tipCents: 20, refundedCents: 100 })).toBe(
      "partial",
    );
    expect(invoiceRefundState({ totalCents: 100, tipCents: 20, refundedCents: 120 })).toBe("full");
  });
});

describe("invoiceDisplayStatus", () => {
  it("reads Refunded / Partly refunded instead of Paid", () => {
    expect(invoiceDisplayStatus({ status: "paid", totalCents: 100, refundedCents: 100 })).toBe(
      "refunded",
    );
    expect(invoiceDisplayStatus({ status: "paid", totalCents: 100, refundedCents: 40 })).toBe(
      "partly_refunded",
    );
    expect(invoiceDisplayStatus({ status: "paid", totalCents: 100, refundedCents: 0 })).toBe(
      "paid",
    );
  });
});
