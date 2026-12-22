import { beforeEach, describe, expect, it, vi } from "vitest";

const bookingFindUnique = vi.fn();
const invoiceFindFirst = vi.fn();
const invoiceCreate = vi.fn();
const providerProfileUpdate = vi.fn();
const quoteFindFirst = vi.fn();
const transaction = vi.fn();
const queryRaw = vi.fn(async () => []);
const invoiceOnBookingComplete = vi.fn();

vi.mock("@/records/lib/prisma", () => ({
  prisma: {
    booking: { findUnique: (...args: unknown[]) => bookingFindUnique(...args) },
    invoice: {
      findFirst: (...args: unknown[]) => invoiceFindFirst(...args),
      create: (...args: unknown[]) => invoiceCreate(...args),
    },
    providerProfile: { update: (...args: unknown[]) => providerProfileUpdate(...args) },
    quote: { findFirst: (...args: unknown[]) => quoteFindFirst(...args) },
    $transaction: (fn: (tx: unknown) => Promise<unknown>) => transaction(fn),
  },
}));

vi.mock("@/records/lib/service-agreements/invoice-on-complete", () => ({
  invoiceOnBookingComplete: (...args: unknown[]) => invoiceOnBookingComplete(...args),
}));

vi.mock("@/records/lib/server/observability", () => ({
  captureException: vi.fn(),
}));

function oneOffBooking(overrides: Record<string, unknown> = {}) {
  return {
    id: "b1",
    status: "completed",
    providerProfileId: "pp1",
    providerServiceId: "ps1",
    quoteId: null,
    customerId: "c1",
    customerName: "Pat",
    customerEmail: "pat@example.com",
    customerPhone: "+15551212",
    customerNotes: null,
    quotedAmountCents: 8000,
    totalChargedCents: null,
    addressLine1: "1 Main",
    addressLine2: null,
    city: "Austin",
    state: "TX",
    zip: "78701",
    serviceAgreementId: null,
    serviceAgreement: null,
    customer: { id: "c1", name: "Pat", email: "pat@example.com", phone: "+15551212" },
    providerService: { id: "ps1", name: "Lawn care" },
    bookingSubservices: [],
    invoices: [],
    ...overrides,
  };
}

describe("ensureDraftInvoiceForCompletedBooking", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
    transaction.mockImplementation(async (fn: (tx: unknown) => Promise<unknown>) => {
      const tx = {
        $queryRaw: queryRaw,
        invoice: { findFirst: invoiceFindFirst, create: invoiceCreate },
        providerProfile: { update: providerProfileUpdate },
      };
      return fn(tx);
    });
    providerProfileUpdate.mockResolvedValue({ nextInvoiceNumber: 2 });
    invoiceCreate.mockResolvedValue({ id: "inv_new" });
    invoiceFindFirst.mockResolvedValue(null);
  });

  it("delegates ServiceAgreement on_complete to invoiceOnBookingComplete", async () => {
    bookingFindUnique.mockResolvedValueOnce(
      oneOffBooking({
        serviceAgreementId: "sa1",
        serviceAgreement: { id: "sa1", invoicePolicy: "on_complete" },
      }),
    );
    invoiceOnBookingComplete.mockResolvedValueOnce({
      status: "created",
      invoiceId: "inv_sa",
      sent: true,
    });

    const { ensureDraftInvoiceForCompletedBooking } =
      await import("@/records/lib/invoices/ensure-draft-invoice-for-completed-booking");
    const result = await ensureDraftInvoiceForCompletedBooking("b1");

    expect(invoiceOnBookingComplete).toHaveBeenCalledWith("b1");
    expect(result).toEqual({
      status: "created",
      invoiceId: "inv_sa",
      source: "agreement",
    });
    expect(invoiceCreate).not.toHaveBeenCalled();
  });

  it("creates a one-off draft from booking amounts", async () => {
    bookingFindUnique.mockResolvedValueOnce(oneOffBooking());

    const { ensureDraftInvoiceForCompletedBooking } =
      await import("@/records/lib/invoices/ensure-draft-invoice-for-completed-booking");
    const result = await ensureDraftInvoiceForCompletedBooking("b1");

    expect(result).toEqual({
      status: "created",
      invoiceId: "inv_new",
      source: "booking",
    });
    // Takes the booking row lock the prepayment webhook takes.
    expect(queryRaw).toHaveBeenCalledTimes(1);
    expect(invoiceCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: "draft",
          bookingId: "b1",
          quoteId: null,
          customerName: "Pat",
        }),
      }),
    );
  });

  it("prefers an accepted quote for one-off drafts", async () => {
    bookingFindUnique.mockResolvedValueOnce(oneOffBooking({ quoteId: "q1" }));
    quoteFindFirst.mockResolvedValueOnce({
      id: "q1",
      customerId: "c1",
      customerName: "Quote Pat",
      customerEmail: "q@example.com",
      customerPhone: null,
      customerAddress: "1 Main, Austin, TX 78701",
      notes: "From quote",
      lineItems: [
        {
          type: "service",
          name: "Full clean",
          description: null,
          unitPriceCents: 12_000,
          quantity: 1,
          unitLabel: null,
          lineTotalCents: 12_000,
          referenceId: "ps1",
          parentLineItemId: null,
        },
      ],
    });

    const { ensureDraftInvoiceForCompletedBooking } =
      await import("@/records/lib/invoices/ensure-draft-invoice-for-completed-booking");
    const result = await ensureDraftInvoiceForCompletedBooking("b1");

    expect(result).toEqual({
      status: "created",
      invoiceId: "inv_new",
      source: "quote",
    });
    expect(invoiceCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          quoteId: "q1",
          customerName: "Quote Pat",
          notes: "From quote",
        }),
      }),
    );
  });

  it("returns existing invoice idempotently", async () => {
    bookingFindUnique.mockResolvedValueOnce(
      oneOffBooking({
        invoices: [{ id: "inv_existing", serviceAgreementId: null }],
      }),
    );

    const { ensureDraftInvoiceForCompletedBooking } =
      await import("@/records/lib/invoices/ensure-draft-invoice-for-completed-booking");
    const result = await ensureDraftInvoiceForCompletedBooking("b1");

    expect(result).toEqual({
      status: "idempotent",
      invoiceId: "inv_existing",
      source: "booking",
    });
    expect(invoiceCreate).not.toHaveBeenCalled();
  });

  it("no-ops when the booking is not completed", async () => {
    bookingFindUnique.mockResolvedValueOnce(oneOffBooking({ status: "accepted" }));

    const { ensureDraftInvoiceForCompletedBooking } =
      await import("@/records/lib/invoices/ensure-draft-invoice-for-completed-booking");
    const result = await ensureDraftInvoiceForCompletedBooking("b1");

    expect(result).toEqual({ status: "noop", reason: "booking_not_completed" });
  });
});
