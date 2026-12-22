import { beforeEach, describe, expect, it, vi } from "vitest";

const invoiceFindMany = vi.hoisted(() => vi.fn());
const invoiceUpdate = vi.hoisted(() => vi.fn((args: unknown) => ({ op: "invoice", args })));
const lineUpdate = vi.hoisted(() => vi.fn((args: unknown) => ({ op: "line", args })));
const transaction = vi.hoisted(() => vi.fn(async (ops: unknown[]) => ops));

vi.mock("@/records/lib/prisma", () => ({
  prisma: {
    invoice: { findMany: invoiceFindMany, update: invoiceUpdate },
    invoiceLineItem: { update: lineUpdate },
    $transaction: transaction,
  },
}));

import { syncDraftInvoiceToJobPrice } from "@/records/lib/invoices/sync-draft-invoice-price";
import { computeInvoiceTotals } from "@/records/lib/validations/invoice";

function draft(overrides: Record<string, unknown> = {}) {
  return {
    id: "inv-1",
    status: "draft",
    sentAt: null,
    quoteId: null,
    serviceAgreementId: null,
    lineItems: [{ id: "li-1", unitPriceCents: 10000, quantity: 1 }],
    ...overrides,
  };
}

const input = {
  bookingId: "b1",
  providerProfileId: "p1",
  previousCents: 10000,
  nextCents: 27500,
};

beforeEach(() => {
  vi.clearAllMocks();
});

describe("syncDraftInvoiceToJobPrice", () => {
  it("moves the auto-made draft invoice to the new job price, fee and total included", async () => {
    invoiceFindMany.mockResolvedValueOnce([draft()]);
    const result = await syncDraftInvoiceToJobPrice(input);

    expect(result).toEqual({ status: "updated", invoiceId: "inv-1" });
    expect(invoiceFindMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { bookingId: "b1", providerProfileId: "p1" } }),
    );
    expect(lineUpdate).toHaveBeenCalledWith({
      where: { id: "li-1" },
      data: { unitPriceCents: 27500, lineTotalCents: 27500 },
    });
    const totals = computeInvoiceTotals([{ unitPriceCents: 27500, quantity: 1 }]);
    expect(invoiceUpdate).toHaveBeenCalledWith({
      where: { id: "inv-1" },
      data: {
        subtotalCents: totals.subtotalCents,
        serviceFeeCents: totals.serviceFeeCents,
        totalCents: totals.totalCents,
      },
    });
  });

  it.each([
    ["it was sent", draft({ status: "sent", sentAt: new Date() })],
    ["it was paid", draft({ status: "paid" })],
    ["it came from a quote", draft({ quoteId: "q1" })],
    [
      "the provider changed the line",
      draft({ lineItems: [{ id: "li-1", unitPriceCents: 12000, quantity: 1 }] }),
    ],
    [
      "the provider added lines",
      draft({
        lineItems: [
          { id: "li-1", unitPriceCents: 10000, quantity: 1 },
          { id: "li-2", unitPriceCents: 2500, quantity: 1 },
        ],
      }),
    ],
  ])("leaves the invoice alone when %s", async (_label, invoice) => {
    invoiceFindMany.mockResolvedValueOnce([invoice]);
    const result = await syncDraftInvoiceToJobPrice(input);
    expect(result.status).toBe("skipped");
    expect(transaction).not.toHaveBeenCalled();
  });

  it("does nothing when the job has no invoice or the price didn't change", async () => {
    invoiceFindMany.mockResolvedValueOnce([]);
    expect((await syncDraftInvoiceToJobPrice(input)).status).toBe("skipped");
    expect((await syncDraftInvoiceToJobPrice({ ...input, nextCents: 10000 })).status).toBe(
      "skipped",
    );
    expect(transaction).not.toHaveBeenCalled();
  });
});
