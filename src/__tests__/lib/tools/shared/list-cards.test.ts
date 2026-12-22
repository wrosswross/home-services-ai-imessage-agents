import { describe, expect, it } from "vitest";

import type { BookingRow, InvoiceRow, QuoteRow } from "@/lib/provider/provider-data";
import {
  buildInvoiceListCard,
  buildQuoteListCard,
  buildUpcomingListCard,
} from "@/lib/tools/shared/list-cards";

const invoice = (over: Partial<InvoiceRow>): InvoiceRow => ({
  id: "inv-1",
  invoiceNumber: "VLG-0001",
  customerName: "Dana Whitfield",
  status: "sent",
  totalCents: 24000,
  sentAt: null,
  paidAt: null,
  createdAt: new Date("2026-11-20T12:00:00Z"),
  ...over,
});

describe("list cards", () => {
  it("lists invoices with status as colored text and links each row", () => {
    const card = buildInvoiceListCard(
      [invoice({}), invoice({ id: "inv-2", status: "paid" }), invoice({ id: "inv-3", status: "overdue" })],
      { totalCount: 27 },
    );
    // totalCount is every invoice, not the 3 on this page.
    expect(card).toMatchObject({ kind: "list", entity: "invoice", title: "Recent invoices", totalCount: 27 });
    expect(card?.rows.map((r) => [r.ref?.id, r.status, r.statusTone])).toEqual([
      ["inv-1", "Sent", "neutral"],
      ["inv-2", "Paid", "positive"],
      ["inv-3", "Overdue", "negative"],
    ]);
    expect(card?.seeAll).toEqual({ screen: "invoices" });
    expect(card?.quickReply?.label).toBe("Who owes me?");
  });

  it("titles a filtered list and drops the owed quick reply when nothing is owed", () => {
    const card = buildInvoiceListCard([invoice({ status: "paid" })], { totalCount: 1, statusFilter: "paid" });
    expect(card?.title).toBe("Paid invoices");
    expect(card?.quickReply).toBeUndefined();
  });

  it("lists quotes", () => {
    const quote: QuoteRow = {
      id: "q-1",
      token: "t",
      customerName: "Bryce Tran",
      customerPhone: null,
      customerEmail: null,
      status: "accepted",
      totalCents: 73550,
      sentAt: null,
      viewedAt: null,
      respondedAt: null,
      createdAt: new Date(),
      validUntil: null,
    };
    const card = buildQuoteListCard([quote], { totalCount: 1 });
    expect(card?.rows[0]).toEqual({
      ref: { entity: "quote", id: "q-1" },
      title: "Bryce Tran",
      amountCents: 73550,
      status: "Accepted",
      statusTone: "positive",
    });
  });

  it("lists upcoming jobs by day and time, with no money", () => {
    const booking: BookingRow = {
      id: "b-1",
      status: "accepted",
      scheduledAt: new Date("2026-11-27T09:00:00Z"),
      estimatedDurationMin: 60,
      customerFirstName: "Marcus",
      customerLastName: "Lee",
      customerPhone: null,
      addressLine1: "412 Oak St",
      city: "Roswell",
      state: "GA",
      zip: "30075",
      quotedAmountCents: 9000,
      serviceCategoryName: "Mowing",
    };
    const card = buildUpcomingListCard([booking], 7, new Date("2026-11-26T10:00:00Z"));
    expect(card?.title).toBe("Upcoming jobs, next 7 days");
    expect(card?.rows[0]).toEqual({
      ref: { entity: "booking", id: "b-1" },
      title: "Marcus Lee",
      subtitle: "Tomorrow, 9:00 AM, Mowing",
    });
    expect(card?.seeAll).toEqual({ screen: "calendar" });
  });

  it("is a valid card with zero rows", () => {
    expect(buildInvoiceListCard([], { totalCount: 0 })?.rows).toEqual([]);
  });

  it("writes lists in Spanish", () => {
    const card = buildInvoiceListCard([invoice({ status: "overdue" })], {
      totalCount: 4,
      statusFilter: "overdue",
      language: "es",
    });
    expect(card?.title).toBe("Facturas: vencida");
    expect(card?.rows[0]?.status).toBe("Vencida");
    expect(card?.quickReply?.label).toBe("¿Quién me debe?");
  });

  it("reads a refunded invoice as Refunded / Partly refunded, not Paid", () => {
    const card = buildInvoiceListCard(
      [
        invoice({ id: "full", status: "paid", totalCents: 100, refundedCents: 100 }),
        invoice({ id: "part", status: "paid", totalCents: 100, refundedCents: 40 }),
      ],
      { totalCount: 2 },
    );
    expect(card?.rows.map((r) => [r.ref?.id, r.status, r.statusTone])).toEqual([
      ["full", "Refunded", "neutral"],
      ["part", "Partly refunded", "neutral"],
    ]);
  });
});
