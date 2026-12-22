// @vitest-environment node

import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const h = vi.hoisted(() => ({
  invoice: { findMany: vi.fn() },
  link: { findMany: vi.fn() },
  payout: { findMany: vi.fn() },
}));
vi.mock("@/records/lib/prisma", () => ({
  prisma: { invoice: h.invoice, quickBooksLink: h.link, stripePayout: h.payout },
}));

import {
  invoiceInScope,
  isStanding,
  loadPayouts,
  loadPlanInvoices,
} from "@/records/lib/quickbooks/deposit-load";

const FROM = new Date("2026-11-01T04:00:00Z");

const row = (over: Record<string, unknown> = {}) => ({
  status: "paid",
  sentAt: new Date("2026-11-19T15:00:00Z"),
  paidAt: new Date("2026-11-23T21:00:00Z"),
  source: "manual",
  importBatchId: null,
  ...over,
});

describe("deposit loads", () => {
  it("counts an invoice as sent to QuickBooks by the same rule as the invoice pass", () => {
    expect(invoiceInScope(row(), FROM)).toBe(true);
    expect(invoiceInScope(row({ sentAt: new Date("2026-10-30T15:00:00Z") }), FROM)).toBe(false);
    expect(invoiceInScope(row({ sentAt: null }), FROM)).toBe(true);
    expect(invoiceInScope(row({ source: "import" }), FROM)).toBe(false);
    expect(invoiceInScope(row({ importBatchId: "b1" }), FROM)).toBe(false);
    expect(invoiceInScope(row({ status: "cancelled" }), FROM)).toBe(false);
  });

  it("treats a deleted deposit as not standing", () => {
    expect(isStanding({ qboId: "1", lastPushedHash: "h" } as never)).toBe(true);
    expect(isStanding({ qboId: "1", lastPushedHash: "deleted" } as never)).toBe(false);
    expect(isStanding(undefined)).toBe(false);
  });

  it("loads payouts from the send-from date, plus older ones whose deposit still stands", async () => {
    h.payout.findMany.mockResolvedValueOnce([{ id: "newer" }, { id: "older" }]);
    await expect(loadPayouts("prov-1", FROM, ["old-1"])).resolves.toEqual([
      { id: "older" },
      { id: "newer" },
    ]);
    const args = h.payout.findMany.mock.calls[0]![0];
    expect(args.where).toEqual({
      providerProfileId: "prov-1",
      OR: [{ arrivalDate: { gte: FROM } }, { id: { in: ["old-1"] } }],
    });
    // The newest payouts, so a long history never hides new ones.
    expect(args.orderBy).toEqual({ arrivalDate: "desc" });
  });

  it("reads each invoice's QuickBooks payment and customer, scoped to the business", async () => {
    h.invoice.findMany.mockResolvedValueOnce([
      {
        id: "inv-1",
        invoiceNumber: "VLG-0050",
        customerId: "cust-1",
        customerName: "Lisa Park",
        totalCents: 24_000,
        tipCents: 2_000,
        ...row(),
      },
    ]);
    h.link.findMany.mockResolvedValueOnce([
      { villageKind: "invoice_payment", villageId: "inv-1", qboId: "301" },
      { villageKind: "customer", villageId: "cust-1", qboId: "58" },
    ]);
    const map = await loadPlanInvoices({
      providerProfileId: "prov-1",
      connectionId: "c1",
      realmId: "r1",
      from: FROM,
      invoiceIds: ["inv-1"],
    });
    expect(map.get("inv-1")).toEqual({
      id: "inv-1",
      invoiceNumber: "VLG-0050",
      customerName: "Lisa Park",
      inScope: true,
      collectedCents: 26_000,
      paymentQboId: "301",
      customerQboId: "58",
    });
    expect(h.invoice.findMany.mock.calls[0]![0].where).toEqual({
      providerProfileId: "prov-1",
      id: { in: ["inv-1"] },
    });
  });
});
