import { describe, it, expect } from "vitest";
import { computeInvoiceTotals, formatInvoiceNumber } from "@/records/lib/validations/invoice";

describe("auto-invoice generation logic", () => {
  it("computes correct totals for a single booking line item", () => {
    const priceCents = 7500;
    const lineItems = [{ unitPriceCents: priceCents, quantity: 1 }];
    const totals = computeInvoiceTotals(lineItems);

    expect(totals.subtotalCents).toBe(7500);
    expect(totals.serviceFeeCents).toBe(0);
    expect(totals.totalCents).toBe(7500);
  });

  it("generates correct invoice number from provider counter", () => {
    let nextNumber = 1;

    const firstInvoice = formatInvoiceNumber(nextNumber);
    nextNumber++;
    const secondInvoice = formatInvoiceNumber(nextNumber);
    nextNumber++;
    const thirdInvoice = formatInvoiceNumber(nextNumber);

    expect(firstInvoice).toBe("VLG-0001");
    expect(secondInvoice).toBe("VLG-0002");
    expect(thirdInvoice).toBe("VLG-0003");
  });

  it("handles high-value bookings", () => {
    const priceCents = 500000;
    const totals = computeInvoiceTotals([{ unitPriceCents: priceCents, quantity: 1 }]);

    expect(totals.subtotalCents).toBe(500000);
    expect(totals.serviceFeeCents).toBe(0);
    expect(totals.totalCents).toBe(500000);
  });

  it("handles zero-price bookings", () => {
    const totals = computeInvoiceTotals([{ unitPriceCents: 0, quantity: 1 }]);

    expect(totals.subtotalCents).toBe(0);
    expect(totals.serviceFeeCents).toBe(0);
    expect(totals.totalCents).toBe(0);
  });

  it("generates sequential invoice numbers for multiple bookings", () => {
    const invoiceNumbers = Array.from({ length: 5 }, (_, i) => formatInvoiceNumber(i + 1));

    expect(invoiceNumbers).toEqual(["VLG-0001", "VLG-0002", "VLG-0003", "VLG-0004", "VLG-0005"]);
  });
});
