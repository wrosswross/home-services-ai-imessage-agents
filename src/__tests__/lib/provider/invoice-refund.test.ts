import { describe, expect, it } from "vitest";

import { describeInvoiceRefund, invoiceRefundState } from "@/lib/provider/invoice-refund";

// $1.00 paid by card, refunded $1.00 at 14:59 UTC.
const REFUNDED_AT = new Date("2026-11-29T14:59:00Z");

describe("invoice refunds as Vinny reads them", () => {
  it("knows a full, partial or missing refund (the tip counts as charged)", () => {
    expect(invoiceRefundState({ totalCents: 100, refundedCents: 100 })).toBe("full");
    expect(invoiceRefundState({ totalCents: 100, tipCents: 20, refundedCents: 100 })).toBe("partial");
    expect(invoiceRefundState({ totalCents: 100, refundedCents: 0 })).toBe("none");
    expect(invoiceRefundState({ totalCents: 100 })).toBe("none");
  });

  it("describes the amount and the day in the provider's zone", () => {
    expect(
      describeInvoiceRefund(
        { totalCents: 100, tipCents: 0, refundedCents: 100, refundedAt: REFUNDED_AT },
        "America/New_York",
      ),
    ).toBe("refunded in full ($1) on Nov 29");
    expect(
      describeInvoiceRefund({ totalCents: 10000, refundedCents: 2500, refundedAt: REFUNDED_AT }),
    ).toBe("$25 refunded on Nov 29, $75 kept");
    // Late evening on the East Coast is the next day in UTC.
    expect(
      describeInvoiceRefund(
        { totalCents: 100, refundedCents: 100, refundedAt: new Date("2026-11-30T03:00:00Z") },
        "America/New_York",
      ),
    ).toBe("refunded in full ($1) on Nov 29");
    expect(describeInvoiceRefund({ totalCents: 100, refundedCents: 0 })).toBeNull();
  });
});
