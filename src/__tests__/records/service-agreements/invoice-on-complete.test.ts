import { beforeEach, describe, expect, it, vi } from "vitest";
import { Prisma } from "@/records/db/client";
import { resolveVisitPriceCents } from "@/records/lib/service-agreements/pricing";

const canRequestReviews = vi.hoisted(() => vi.fn(async (..._args: unknown[]) => true));
vi.mock("@/records/lib/reviews/review-plan", () => ({
  providerCanRequestReviews: (...args: unknown[]) => canRequestReviews(...args),
}));

const bookingFindUnique = vi.fn();
const bookingCount = vi.fn();
const providerProfileUpdate = vi.fn();
const invoiceCreate = vi.fn();
const invoiceUpdate = vi.fn();
const transaction = vi.fn();
const signedCommsFetch = vi.fn();
const inngestSend = vi.fn();

vi.mock("@/records/lib/prisma", () => ({
  prisma: {
    booking: {
      findUnique: (...args: unknown[]) => bookingFindUnique(...args),
      count: (...args: unknown[]) => bookingCount(...args),
    },
    providerProfile: {
      update: (...args: unknown[]) => providerProfileUpdate(...args),
    },
    invoice: {
      create: (...args: unknown[]) => invoiceCreate(...args),
      update: (...args: unknown[]) => invoiceUpdate(...args),
    },
    $transaction: (fn: (tx: unknown) => Promise<unknown>) => transaction(fn),
  },
}));

vi.mock("@/records/lib/comms/server", () => ({
  signedCommsFetch: (...args: unknown[]) => signedCommsFetch(...args),
  CommsNotConfiguredError: class extends Error {},
}));

vi.mock("@/records/inngest/client", () => ({
  inngest: {
    send: (...args: unknown[]) => inngestSend(...args),
  },
}));

vi.mock("@/records/lib/server/observability", () => ({
  captureException: vi.fn(),
}));

vi.mock("@/records/lib/reviews/review-destination", () => ({
  loadProviderReviewSettings: vi.fn().mockResolvedValue({
    enabled: true,
    destination: "village",
    reviewUrl: null,
    autoSendAfterJob: true,
    askByDefault: true,
    delayMinutes: 15,
  }),
}));

describe("resolveVisitPriceCents", () => {
  it("uses firstVisitPriceCents for visit index 1 when set", () => {
    expect(
      resolveVisitPriceCents({
        visitIndex: 1,
        recurringPriceCents: 5000,
        firstVisitPriceCents: 7500,
      }),
    ).toBe(7500);
  });

  it("falls back to recurring for visit 1 when first visit unset", () => {
    expect(
      resolveVisitPriceCents({
        visitIndex: 1,
        recurringPriceCents: 5000,
        firstVisitPriceCents: null,
      }),
    ).toBe(5000);
  });

  it("uses recurring for visit index > 1", () => {
    expect(
      resolveVisitPriceCents({
        visitIndex: 2,
        recurringPriceCents: 5000,
        firstVisitPriceCents: 7500,
      }),
    ).toBe(5000);
  });
});

describe("invoiceOnBookingComplete", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
    transaction.mockImplementation(async (fn: (tx: unknown) => Promise<unknown>) => {
      const tx = {
        providerProfile: { update: providerProfileUpdate },
        invoice: { create: invoiceCreate },
      };
      return fn(tx);
    });
    providerProfileUpdate.mockResolvedValue({ nextInvoiceNumber: 2 });
    invoiceCreate.mockResolvedValue({ id: "inv_1" });
    invoiceUpdate.mockResolvedValue({ sendRetryCount: 1 });
    signedCommsFetch.mockResolvedValue({
      ok: true,
      text: async () => "",
    });
    inngestSend.mockResolvedValue(undefined);
  });

  it("no-ops when booking has no serviceAgreementId", async () => {
    bookingFindUnique.mockResolvedValueOnce({
      id: "b1",
      status: "completed",
      scheduledAt: new Date("2026-04-01T12:00:00Z"),
      createdAt: new Date("2026-03-01T12:00:00Z"),
      serviceAgreementId: null,
      providerProfileId: "pp1",
      providerServiceId: null,
      serviceAgreement: null,
    });

    const { invoiceOnBookingComplete } =
      await import("@/records/lib/service-agreements/invoice-on-complete");
    const result = await invoiceOnBookingComplete("b1");
    expect(result).toEqual({ status: "noop", reason: "no_agreement" });
    expect(invoiceCreate).not.toHaveBeenCalled();
  });

  it("never invoices or texts for an imported history visit", async () => {
    bookingFindUnique.mockResolvedValueOnce({
      id: "b-imp",
      status: "completed",
      scheduledAt: new Date("2025-04-01T12:00:00Z"),
      createdAt: new Date("2026-11-26T12:00:00Z"),
      source: "import",
      importBatchId: "batch-1",
      serviceAgreementId: "sa1",
      providerProfileId: "pp1",
      providerServiceId: null,
      serviceAgreement: { id: "sa1", status: "active", invoicePolicy: "on_complete" },
    });

    const { invoiceOnBookingComplete } =
      await import("@/records/lib/service-agreements/invoice-on-complete");
    const result = await invoiceOnBookingComplete("b-imp");
    expect(result).toEqual({ status: "noop", reason: "imported_record" });
    expect(invoiceCreate).not.toHaveBeenCalled();
    expect(signedCommsFetch).not.toHaveBeenCalled();
    expect(inngestSend).not.toHaveBeenCalled();
  });

  it("creates invoice at first-visit price for visit index 1", async () => {
    bookingFindUnique.mockResolvedValueOnce({
      id: "b1",
      status: "completed",
      scheduledAt: new Date("2026-04-01T12:00:00Z"),
      createdAt: new Date("2026-03-01T12:00:00Z"),
      serviceAgreementId: "sa1",
      providerProfileId: "pp1",
      providerServiceId: "ps1",
      serviceAgreement: {
        id: "sa1",
        status: "active",
        invoicePolicy: "on_complete",
        title: "Lawn care",
        recurringPriceCents: 5000,
        firstVisitPriceCents: 7500,
        conversationId: "conv1",
        customerId: "cust1",
        addressLine1: "1 Main",
        addressLine2: null,
        city: "Austin",
        state: "TX",
        zip: "78701",
        customer: {
          id: "cust1",
          name: "Pat",
          email: "pat@example.com",
          phone: "+15551212",
          addressLine1: null,
          city: null,
          state: null,
          zip: null,
        },
      },
    });
    bookingCount.mockResolvedValueOnce(1);

    const { invoiceOnBookingComplete } =
      await import("@/records/lib/service-agreements/invoice-on-complete");
    const result = await invoiceOnBookingComplete("b1");

    expect(result).toEqual({
      status: "created",
      invoiceId: "inv_1",
      sent: true,
    });
    expect(invoiceCreate).toHaveBeenCalled();
    const createArg = invoiceCreate.mock.calls[0]![0] as {
      data: {
        totalCents: number;
        serviceAgreementId: string;
        bookingId: string;
        lineItems: { create: Array<{ unitPriceCents: number }> };
      };
    };
    expect(createArg.data.totalCents).toBe(7500);
    expect(createArg.data.serviceAgreementId).toBe("sa1");
    expect(createArg.data.bookingId).toBe("b1");
    expect((createArg.data as { requestReviewOnPaid?: boolean }).requestReviewOnPaid).toBe(true);
    expect(createArg.data.lineItems.create[0]!.unitPriceCents).toBe(7500);
    expect(signedCommsFetch).toHaveBeenCalledWith(
      "pp1",
      "/api/inbox/invoices/inv_1/send",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ conversationId: "conv1" }),
      }),
    );
  });

  it("treats unique constraint as idempotent success", async () => {
    bookingFindUnique.mockResolvedValueOnce({
      id: "b1",
      status: "completed",
      scheduledAt: new Date("2026-04-01T12:00:00Z"),
      createdAt: new Date("2026-03-01T12:00:00Z"),
      serviceAgreementId: "sa1",
      providerProfileId: "pp1",
      providerServiceId: null,
      serviceAgreement: {
        id: "sa1",
        status: "active",
        invoicePolicy: "on_complete",
        title: null,
        recurringPriceCents: 5000,
        firstVisitPriceCents: null,
        conversationId: null,
        customerId: "cust1",
        addressLine1: null,
        addressLine2: null,
        city: null,
        state: null,
        zip: null,
        customer: {
          id: "cust1",
          name: "Pat",
          email: null,
          phone: null,
          addressLine1: null,
          city: null,
          state: null,
          zip: null,
        },
      },
    });
    bookingCount.mockResolvedValueOnce(2);
    transaction.mockRejectedValueOnce(
      new Prisma.PrismaClientKnownRequestError("Unique constraint", {
        code: "P2002",
        clientVersion: "test",
        meta: { target: ["service_agreement_id", "booking_id"] },
      }),
    );

    const { invoiceOnBookingComplete } =
      await import("@/records/lib/service-agreements/invoice-on-complete");
    const result = await invoiceOnBookingComplete("b1");
    expect(result).toEqual({ status: "idempotent" });
    expect(signedCommsFetch).not.toHaveBeenCalled();
  });

  it("marks send failure and enqueues retry without dropping invoice", async () => {
    bookingFindUnique.mockResolvedValueOnce({
      id: "b1",
      status: "completed",
      scheduledAt: new Date("2026-04-01T12:00:00Z"),
      createdAt: new Date("2026-03-01T12:00:00Z"),
      serviceAgreementId: "sa1",
      providerProfileId: "pp1",
      providerServiceId: null,
      serviceAgreement: {
        id: "sa1",
        status: "active",
        invoicePolicy: "on_complete",
        title: "Visit",
        recurringPriceCents: 4000,
        firstVisitPriceCents: null,
        conversationId: null,
        customerId: "cust1",
        addressLine1: null,
        addressLine2: null,
        city: null,
        state: null,
        zip: null,
        customer: {
          id: "cust1",
          name: "Pat",
          email: null,
          phone: null,
          addressLine1: null,
          city: null,
          state: null,
          zip: null,
        },
      },
    });
    bookingCount.mockResolvedValueOnce(3);
    signedCommsFetch.mockResolvedValueOnce({
      ok: false,
      status: 502,
      text: async () => "upstream down",
    });

    const { invoiceOnBookingComplete } =
      await import("@/records/lib/service-agreements/invoice-on-complete");
    const result = await invoiceOnBookingComplete("b1");

    expect(result).toEqual({
      status: "created",
      invoiceId: "inv_1",
      sent: false,
    });
    expect(invoiceUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "inv_1" },
        data: expect.objectContaining({
          sendLastError: expect.any(String),
          sendRetryCount: { increment: 1 },
        }),
      }),
    );
    expect(inngestSend).toHaveBeenCalledWith({
      name: "village/agreement-invoice.send-retry",
      data: { invoiceId: "inv_1" },
    });
  });
});
