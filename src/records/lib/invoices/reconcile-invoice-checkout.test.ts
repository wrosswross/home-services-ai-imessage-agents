import { beforeEach, describe, expect, it, vi } from "vitest";

const invoiceFindFirst = vi.fn();
const invoiceUpdate = vi.fn();
const bookingFindUnique = vi.fn();
const bookingUpdate = vi.fn();
const transaction = vi.fn();
const recordInvoicePaid = vi.fn();

vi.mock("@/records/lib/prisma", () => ({
  prisma: {
    invoice: {
      findFirst: (...args: unknown[]) => invoiceFindFirst(...args),
      update: (...args: unknown[]) => invoiceUpdate(...args),
    },
    booking: {
      findUnique: (...args: unknown[]) => bookingFindUnique(...args),
      update: (...args: unknown[]) => bookingUpdate(...args),
    },
    $transaction: (fn: (tx: unknown) => Promise<unknown>) => transaction(fn),
  },
}));

vi.mock("@/records/lib/invoices/record-invoice-paid", () => ({
  recordInvoicePaid: (...args: unknown[]) => recordInvoicePaid(...args),
}));

function paidSession(overrides: Record<string, unknown> = {}) {
  return {
    id: "cs_1",
    status: "complete",
    payment_status: "paid",
    payment_intent: "pi_1",
    amount_total: 10_500,
    metadata: {
      purpose: "invoice_payment",
      villageInvoiceId: "inv_1",
      villageInvoiceToken: "tok",
      villageTipCents: "500",
    },
    ...overrides,
  };
}

describe("reconcileInvoiceCheckoutSession", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
    transaction.mockImplementation(async (fn: (tx: unknown) => Promise<unknown>) => {
      const tx = {
        invoice: { update: invoiceUpdate },
        booking: { findUnique: bookingFindUnique, update: bookingUpdate },
      };
      return fn(tx);
    });
    recordInvoicePaid.mockResolvedValue({ id: "n1" });
  });

  it("ignores non-invoice checkout purposes", async () => {
    const { reconcileInvoiceCheckoutSession } =
      await import("@/records/lib/invoices/reconcile-invoice-checkout");
    const result = await reconcileInvoiceCheckoutSession(
      paidSession({ metadata: { purpose: "storefront_booking" } }) as never,
    );
    expect(result).toEqual({ status: "ignored", reason: "not_invoice_payment" });
    expect(invoiceFindFirst).not.toHaveBeenCalled();
  });

  it("returns processing for completed sessions that are not yet paid", async () => {
    invoiceFindFirst.mockResolvedValueOnce({
      id: "inv_1",
      status: "sent",
      totalCents: 10_000,
      bookingId: "b1",
      tipCents: 0,
    });
    invoiceUpdate.mockResolvedValueOnce({});

    const { reconcileInvoiceCheckoutSession } =
      await import("@/records/lib/invoices/reconcile-invoice-checkout");
    const result = await reconcileInvoiceCheckoutSession(
      paidSession({ payment_status: "unpaid", status: "complete" }) as never,
    );

    expect(result).toEqual({ status: "processing", invoiceId: "inv_1" });
    expect(recordInvoicePaid).not.toHaveBeenCalled();
    expect(bookingUpdate).not.toHaveBeenCalled();
  });

  it("marks paid, advances booking to paid_out, and records once", async () => {
    invoiceFindFirst.mockResolvedValueOnce({
      id: "inv_1",
      status: "sent",
      totalCents: 10_000,
      bookingId: "b1",
      tipCents: 0,
    });
    invoiceUpdate.mockResolvedValue({});
    bookingFindUnique.mockResolvedValueOnce({ id: "b1", status: "completed" });
    bookingUpdate.mockResolvedValueOnce({});

    const { reconcileInvoiceCheckoutSession } =
      await import("@/records/lib/invoices/reconcile-invoice-checkout");
    const result = await reconcileInvoiceCheckoutSession(paidSession() as never);

    expect(result).toEqual({ status: "paid", invoiceId: "inv_1", alreadyPaid: false });
    expect(invoiceUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: "paid",
          paymentSource: "stripe",
          tipCents: 500,
          stripeCheckoutSessionId: "cs_1",
          stripePaymentIntentId: "pi_1",
        }),
      }),
    );
    expect(bookingUpdate).toHaveBeenCalledWith({
      where: { id: "b1" },
      data: { status: "paid_out" },
    });
    expect(recordInvoicePaid).toHaveBeenCalledTimes(1);
    expect(recordInvoicePaid).toHaveBeenCalledWith("inv_1");
  });

  it("is idempotent when the invoice is already paid", async () => {
    invoiceFindFirst.mockResolvedValueOnce({
      id: "inv_1",
      status: "paid",
      totalCents: 10_000,
      bookingId: "b1",
      tipCents: 500,
    });
    invoiceUpdate.mockResolvedValue({});
    bookingFindUnique.mockResolvedValueOnce({ id: "b1", status: "paid_out" });

    const { reconcileInvoiceCheckoutSession } =
      await import("@/records/lib/invoices/reconcile-invoice-checkout");
    const first = await reconcileInvoiceCheckoutSession(paidSession() as never);
    expect(first).toEqual({ status: "paid", invoiceId: "inv_1", alreadyPaid: true });
    expect(recordInvoicePaid).toHaveBeenCalledTimes(1);
    expect(bookingUpdate).not.toHaveBeenCalled();
  });
});
