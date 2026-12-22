// @vitest-environment node

import { describe, expect, it } from "vitest";

import {
  buildInvoiceLines,
  collectedCents,
  docNumberCandidates,
  invoiceCreateBody,
  invoiceFields,
  invoiceHash,
  invoiceUpdateBody,
  isUsCompany,
  localDate,
  paymentFields,
  paymentMethodOf,
  voidBody,
  type InvoiceForSync,
  type LineItemRefs,
} from "@/records/lib/quickbooks/invoice-payloads";

const TZ = "America/New_York";

const invoice = (over: Partial<InvoiceForSync> = {}): InvoiceForSync => ({
  id: "inv-1",
  invoiceNumber: "VLG-0050",
  status: "paid",
  customerId: "cust-1",
  customerName: "Lisa Park",
  customerEmail: "lisa@example.com",
  totalCents: 24_000,
  tipCents: 2_000,
  serviceFeeCents: 0,
  // Mon Nov 23, 4:11 PM in Atlanta.
  sentAt: new Date("2026-11-19T15:00:00Z"),
  paidAt: new Date("2026-11-23T21:11:00Z"),
  dueAt: null,
  createdAt: new Date("2026-11-19T14:00:00Z"),
  paymentSource: "stripe",
  paymentMethod: null,
  notes: null,
  stripePaymentIntentId: "pi_123",
  lineItems: [
    {
      type: "service",
      referenceId: "svc-wash",
      name: "House wash",
      description: null,
      unitPriceCents: 24_000,
      quantity: 1,
      lineTotalCents: 24_000,
    },
  ],
  ...over,
});

const refs = (over: Partial<LineItemRefs> = {}): LineItemRefs => ({
  itemFor: (type, id) => (type === "service" && id === "svc-wash" ? "11" : null),
  otherServicesItemId: "90",
  tipItemId: "91",
  discountItemId: "92",
  ...over,
});

const credit = () => ({
  type: "credit" as const,
  referenceId: null,
  name: "Returning customer",
  description: null,
  unitPriceCents: -1_000,
  quantity: 1,
  lineTotalCents: -1_000,
});

describe("buildInvoiceLines", () => {
  it("maps a service to its item, non-taxable, and adds the tip as a Tip line", () => {
    const built = buildInvoiceLines(invoice(), refs());
    expect(built).toEqual({
      ok: true,
      totalCents: 26_000,
      lines: [
        {
          DetailType: "SalesItemLineDetail",
          Amount: 240,
          Description: "House wash",
          SalesItemLineDetail: {
            ItemRef: { value: "11" },
            TaxCodeRef: { value: "NON" },
            Qty: 1,
            UnitPrice: 240,
          },
        },
        {
          DetailType: "SalesItemLineDetail",
          Amount: 20,
          Description: "Tip",
          SalesItemLineDetail: { ItemRef: { value: "91" }, TaxCodeRef: { value: "NON" } },
        },
      ],
    });
  });

  it("sends TaxCodeRef NON only for a US company (NON is a US code)", () => {
    const built = buildInvoiceLines(
      invoice({ serviceFeeCents: 500, lineItems: [...invoice().lineItems, credit()] }),
      refs({ usCompany: false }),
    );
    if (!built.ok) throw new Error("expected lines");
    expect(built.lines).toHaveLength(4);
    for (const line of built.lines) {
      expect(line.SalesItemLineDetail).not.toHaveProperty("TaxCodeRef");
    }
  });

  it("reads CompanyInfo.Country: the US (or not read yet) is US, anything else isn't", () => {
    for (const us of ["US", "us", " USA ", "United States", null, ""]) {
      expect(isUsCompany(us)).toBe(true);
    }
    for (const other of ["CA", "GB", "AU", "IN", "France"]) {
      expect(isUsCompany(other)).toBe(false);
    }
  });

  it("sends unmapped and custom lines to Other services, credits to Discounts as negative", () => {
    const built = buildInvoiceLines(
      invoice({
        tipCents: 0,
        totalCents: 9_000,
        lineItems: [
          {
            type: "service",
            referenceId: "svc-gone",
            name: "Gutter cleaning",
            description: "Front only",
            unitPriceCents: 7_000,
            quantity: 1,
            lineTotalCents: 7_000,
          },
          {
            type: "custom",
            referenceId: null,
            name: "Haul away",
            description: null,
            unitPriceCents: 1_250,
            quantity: 2.5,
            lineTotalCents: 3_125,
          },
          {
            type: "credit",
            referenceId: null,
            name: "Neighbor discount",
            description: null,
            unitPriceCents: -1_125,
            quantity: 1,
            lineTotalCents: -1_125,
          },
        ],
      }),
      refs(),
    );
    expect(built.ok).toBe(true);
    if (!built.ok) return;
    expect(built.totalCents).toBe(9_000);
    expect(
      built.lines.map(
        (line) => (line.SalesItemLineDetail as { ItemRef: { value: string } }).ItemRef.value,
      ),
    ).toEqual(["90", "90", "92"]);
    expect(built.lines[0]!.Description).toBe("Gutter cleaning, Front only");
    // 2.5 x $12.50 = $31.25 exactly: quantity and unit price go.
    expect(built.lines[1]!.SalesItemLineDetail).toMatchObject({ Qty: 2.5, UnitPrice: 12.5 });
    expect(built.lines[2]).toMatchObject({ Amount: -11.25 });
    expect(built.lines[2]!.SalesItemLineDetail).not.toHaveProperty("Qty");
  });

  it("leaves quantity off when it doesn't multiply to the line total", () => {
    const built = buildInvoiceLines(
      invoice({
        tipCents: 0,
        lineItems: [
          {
            type: "custom",
            referenceId: null,
            name: "Hours",
            description: null,
            unitPriceCents: 3_333,
            quantity: 1.333,
            lineTotalCents: 4_443,
          },
        ],
      }),
      refs(),
    );
    expect(built.ok && built.lines[0]!.SalesItemLineDetail).toEqual({
      ItemRef: { value: "90" },
      TaxCodeRef: { value: "NON" },
    });
  });

  it("says which special item it waits for", () => {
    expect(buildInvoiceLines(invoice(), refs({ tipItemId: null }))).toEqual({
      ok: false,
      waitingFor: "tip_item",
    });
    expect(
      buildInvoiceLines(
        invoice({ lineItems: [{ ...invoice().lineItems[0]!, referenceId: null }] }),
        refs({ otherServicesItemId: null }),
      ),
    ).toEqual({ ok: false, waitingFor: "other_services_item" });
  });
});

describe("invoice bodies", () => {
  it("dates the invoice on the day it was sent, in the business's zone, with a private note", () => {
    const built = buildInvoiceLines(invoice(), refs());
    if (!built.ok) throw new Error("lines");
    const fields = invoiceFields({
      invoice: invoice(),
      customerQboId: "58",
      lines: built.lines,
      timeZone: TZ,
    });
    expect(fields).toMatchObject({
      CustomerRef: { value: "58" },
      TxnDate: "2026-11-19",
      PrivateNote: "Village invoice VLG-0050",
      BillEmail: { Address: "lisa@example.com" },
    });
    expect(fields).not.toHaveProperty("TxnTaxDetail");
    expect(invoiceCreateBody(fields, "VLG-0050")).toMatchObject({ DocNumber: "VLG-0050" });
    expect(invoiceUpdateBody(fields, { qboId: "130", syncToken: "2" })).toMatchObject({
      Id: "130",
      SyncToken: "2",
      sparse: true,
      Line: built.lines,
    });
    expect(voidBody({ qboId: "130", syncToken: "3" })).toEqual({ Id: "130", SyncToken: "3" });
  });

  it("changes the hash only when what Village sends changes", () => {
    const a = invoiceFields({ invoice: invoice(), customerQboId: "58", lines: [], timeZone: TZ });
    const b = invoiceFields({
      invoice: invoice({ notes: "gate code 1234" }),
      customerQboId: "58",
      lines: [],
      timeZone: TZ,
    });
    const c = invoiceFields({
      invoice: invoice({ dueAt: new Date("2026-12-01T12:00:00Z") }),
      customerQboId: "58",
      lines: [],
      timeZone: TZ,
    });
    expect(invoiceHash(a)).toBe(invoiceHash(b));
    expect(invoiceHash(a)).not.toBe(invoiceHash(c));
  });

  it("tries Village's number, then prefixed ones, all within 21 characters", () => {
    expect(docNumberCandidates("VLG-0050")).toEqual([
      "VLG-0050",
      "V-VLG-0050",
      "V2-VLG-0050",
      "V3-VLG-0050",
    ]);
    for (const value of docNumberCandidates("X".repeat(30)))
      expect(value.length).toBeLessThanOrEqual(21);
  });

  it("formats local dates across midnight UTC", () => {
    expect(localDate(new Date("2026-11-24T03:30:00Z"), TZ)).toBe("2026-11-23");
    expect(localDate(new Date("2026-11-24T03:30:00Z"), "Not/AZone")).toBe("2026-11-23");
  });
});

describe("payments", () => {
  it("applies the collected amount to the invoice, with no deposit account (Undeposited Funds)", () => {
    const body = paymentFields({
      invoice: invoice(),
      customerQboId: "58",
      invoiceQboId: "130",
      amountCents: collectedCents(invoice()),
      paymentMethodId: "4",
      timeZone: TZ,
    });
    expect(body).toEqual({
      CustomerRef: { value: "58" },
      TotalAmt: 260,
      TxnDate: "2026-11-23",
      PrivateNote: "Village invoice VLG-0050, card through Stripe (pi_123)",
      PaymentMethodRef: { value: "4" },
      Line: [{ Amount: 260, LinkedTxn: [{ TxnId: "130", TxnType: "Invoice" }] }],
    });
    expect(body).not.toHaveProperty("DepositToAccountRef");
  });

  it("knows the method: Stripe is a card; else the stored method; else the old notes line", () => {
    expect(paymentMethodOf({ paymentSource: "stripe", paymentMethod: null, notes: null })).toBe(
      "card",
    );
    expect(paymentMethodOf({ paymentSource: "other", paymentMethod: "venmo", notes: null })).toBe(
      "venmo",
    );
    expect(
      paymentMethodOf({
        paymentSource: "other",
        paymentMethod: null,
        notes: "Thanks!\nPaid by check.",
      }),
    ).toBe("check");
    expect(
      paymentMethodOf({ paymentSource: "other", paymentMethod: "other", notes: "Paid by cash." }),
    ).toBeNull();
    expect(
      paymentMethodOf({ paymentSource: "unknown", paymentMethod: null, notes: null }),
    ).toBeNull();
  });
});
