import { describe, expect, it } from "vitest";
import {
  fieldPaymentStatusFromCheckoutSession,
  fieldPaymentStatusFromInvoice,
  publicInvoicePayUrl,
} from "@/records/lib/invoices/field-payment-status";

describe("field payment QR / session status contracts", () => {
  it("builds the public invoice URL the QR encodes", () => {
    expect(publicInvoicePayUrl("https://village.example.com/", "tokABC")).toBe(
      "https://village.example.com/invoices/tokABC",
    );
  });

  it("maps Checkout sessions: paid vs processing vs waiting", () => {
    expect(
      fieldPaymentStatusFromCheckoutSession({
        status: "complete",
        payment_status: "paid",
      }),
    ).toBe("paid");
    expect(
      fieldPaymentStatusFromCheckoutSession({
        status: "complete",
        payment_status: "unpaid",
      }),
    ).toBe("processing");
    expect(
      fieldPaymentStatusFromCheckoutSession({
        status: "open",
        payment_status: "unpaid",
      }),
    ).toBe("waiting");
  });

  it("never treats a sent invoice with an open Checkout as Payment Received", () => {
    expect(
      fieldPaymentStatusFromInvoice({
        status: "sent",
        paidAt: null,
        stripeCheckoutSessionId: "cs_pending",
      }),
    ).toBe("processing");
    expect(
      fieldPaymentStatusFromInvoice({
        status: "sent",
        paidAt: null,
        stripeCheckoutSessionId: null,
      }),
    ).toBe("waiting");
    expect(
      fieldPaymentStatusFromInvoice({
        status: "paid",
        paidAt: new Date("2026-08-31T12:00:00.000Z"),
      }),
    ).toBe("paid");
  });
});
