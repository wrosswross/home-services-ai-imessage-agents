import { beforeEach, describe, expect, it, vi } from "vitest";
import { Prisma } from "@/records/db/client";

/**
 * The autopay branch of invoiceOnBookingComplete: with a
 * usable card the invoice is created `scheduled`, the charge is queued and no
 * pay link goes out; otherwise today's pay-link flow runs unchanged.
 */

const m = vi.hoisted(() => ({
  bookingFindUnique: vi.fn(),
  bookingCount: vi.fn(),
  providerProfileUpdate: vi.fn(),
  invoiceCreate: vi.fn(),
  invoiceUpdate: vi.fn(),
  invoiceUpdateMany: vi.fn(),
  transaction: vi.fn(),
  signedCommsFetch: vi.fn(),
  inngestSend: vi.fn(),
  checkAutopayEligibility: vi.fn(),
}));

vi.mock("@/records/lib/reviews/review-plan", () => ({ providerCanRequestReviews: async () => false }));
vi.mock("@/records/lib/reviews/review-destination", () => ({
  loadProviderReviewSettings: async () => ({ askByDefault: false }),
}));
vi.mock("@/records/lib/prisma", () => ({
  prisma: {
    booking: { findUnique: m.bookingFindUnique, count: m.bookingCount },
    invoice: { update: m.invoiceUpdate, updateMany: m.invoiceUpdateMany },
    $transaction: (fn: (tx: unknown) => Promise<unknown>) => m.transaction(fn),
  },
}));
vi.mock("@/records/lib/comms/server", () => ({
  signedCommsFetch: m.signedCommsFetch,
  CommsNotConfiguredError: class extends Error {},
}));
vi.mock("@/records/inngest/client", () => ({ inngest: { send: m.inngestSend } }));
vi.mock("@/records/lib/server/observability", () => ({ captureException: vi.fn() }));
vi.mock("@/records/lib/autopay/charge-eligibility", () => ({
  AUTOPAY_CHARGE_REQUESTED_EVENT: "village/autopay.charge-requested",
  checkAutopayEligibility: m.checkAutopayEligibility,
}));

function completedPlanVisit(over: { autopayEnabled?: boolean; source?: string } = {}) {
  return {
    id: "b1",
    status: "completed",
    scheduledAt: new Date("2026-11-27T14:00:00Z"),
    createdAt: new Date("2026-11-01T12:00:00Z"),
    source: over.source ?? "manual",
    importBatchId: over.source === "import" ? "batch_1" : null,
    serviceAgreementId: "sa1",
    providerProfileId: "pp1",
    providerServiceId: null,
    providerProfile: { id: "pp1", tier: "GROWTH", planSource: "stripe", stripeConnectId: "acct_1" },
    serviceAgreement: {
      id: "sa1",
      status: "active",
      invoicePolicy: "on_complete",
      autopayEnabled: over.autopayEnabled ?? true,
      source: "manual",
      importBatchId: null,
      title: "Weekly mow",
      recurringPriceCents: 4000,
      firstVisitPriceCents: null,
      conversationId: "conv1",
      communicationPlan: {},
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
        phone: "+14045550123",
        stripeCustomerId: "cus_123",
        addressLine1: null,
        city: null,
        state: null,
        zip: null,
      },
    },
  };
}

const ELIGIBLE = {
  eligible: true,
  card: { stripePaymentMethodId: "pm_card", brand: "visa", last4: "4242" },
  stripeAccountId: "acct_1",
  stripeCustomerId: "cus_123",
};

async function complete() {
  const { invoiceOnBookingComplete } = await import("@/records/lib/service-agreements/invoice-on-complete");
  return invoiceOnBookingComplete("b1");
}

const createdData = () =>
  (m.invoiceCreate.mock.calls[0]![0] as { data: Record<string, unknown> }).data;
const payLinkSends = () =>
  m.signedCommsFetch.mock.calls.filter((c) => String(c[1]).endsWith("/send"));

beforeEach(() => {
  vi.resetModules();
  vi.clearAllMocks();
  m.transaction.mockImplementation(async (fn: (tx: unknown) => Promise<unknown>) =>
    fn({
      providerProfile: { update: m.providerProfileUpdate },
      invoice: { create: m.invoiceCreate },
    }),
  );
  m.providerProfileUpdate.mockResolvedValue({ nextInvoiceNumber: 8 });
  m.invoiceCreate.mockResolvedValue({ id: "inv_1" });
  m.invoiceUpdate.mockResolvedValue({ sendRetryCount: 1 });
  m.invoiceUpdateMany.mockResolvedValue({ count: 1 });
  m.signedCommsFetch.mockResolvedValue({ ok: true, text: async () => "" });
  m.inngestSend.mockResolvedValue(undefined);
  m.bookingCount.mockResolvedValue(2);
  m.checkAutopayEligibility.mockResolvedValue(ELIGIBLE);
});

describe("invoiceOnBookingComplete: autopay", () => {
  it("autopay on with a card: invoice scheduled, charge queued, no pay link", async () => {
    m.bookingFindUnique.mockResolvedValueOnce(completedPlanVisit());

    const result = await complete();

    expect(result).toEqual({
      status: "created",
      invoiceId: "inv_1",
      sent: false,
      autopayScheduled: true,
    });
    expect(m.checkAutopayEligibility).toHaveBeenCalledWith(
      expect.objectContaining({ invoiceTotalCents: 4000 }),
    );
    expect(createdData().autopayStatus).toBe("scheduled");
    expect(m.inngestSend).toHaveBeenCalledWith({
      id: "autopay-charge:inv_1:1",
      name: "village/autopay.charge-requested",
      data: { invoiceId: "inv_1", attemptNumber: 1 },
    });
    expect(m.signedCommsFetch).not.toHaveBeenCalled();
  });

  it("autopay on without a usable card: today's pay link, no charge", async () => {
    m.bookingFindUnique.mockResolvedValueOnce(completedPlanVisit());
    m.checkAutopayEligibility.mockResolvedValueOnce({ eligible: false, reason: "no_card" });

    const result = await complete();

    expect(result).toEqual({ status: "created", invoiceId: "inv_1", sent: true });
    expect(createdData()).not.toHaveProperty("autopayStatus");
    expect(m.inngestSend).not.toHaveBeenCalled();
    expect(payLinkSends()).toHaveLength(1);
  });

  it("autopay off: today's pay link, eligibility never checked", async () => {
    m.bookingFindUnique.mockResolvedValueOnce(completedPlanVisit({ autopayEnabled: false }));

    const result = await complete();

    expect(result).toEqual({ status: "created", invoiceId: "inv_1", sent: true });
    expect(m.checkAutopayEligibility).not.toHaveBeenCalled();
    expect(m.inngestSend).not.toHaveBeenCalled();
    expect(payLinkSends()).toHaveLength(1);
  });

  it("an imported visit is never invoiced, charged or texted", async () => {
    m.bookingFindUnique.mockResolvedValueOnce(completedPlanVisit({ source: "import" }));

    const result = await complete();

    expect(result).toEqual({ status: "noop", reason: "imported_record" });
    expect(m.checkAutopayEligibility).not.toHaveBeenCalled();
    expect(m.invoiceCreate).not.toHaveBeenCalled();
    expect(m.inngestSend).not.toHaveBeenCalled();
    expect(m.signedCommsFetch).not.toHaveBeenCalled();
  });

  it("a repeated completion queues no second charge", async () => {
    m.bookingFindUnique.mockResolvedValueOnce(completedPlanVisit());
    m.transaction.mockRejectedValueOnce(
      new Prisma.PrismaClientKnownRequestError("Unique constraint", {
        code: "P2002",
        clientVersion: "test",
        meta: { target: ["service_agreement_id", "booking_id"] },
      }),
    );

    const result = await complete();

    expect(result).toEqual({ status: "idempotent" });
    expect(m.inngestSend).not.toHaveBeenCalled();
    expect(m.signedCommsFetch).not.toHaveBeenCalled();
  });

  it("if the charge can't be queued, the invoice goes back to the pay link", async () => {
    m.bookingFindUnique.mockResolvedValueOnce(completedPlanVisit());
    m.inngestSend.mockRejectedValueOnce(new Error("inngest down"));

    const result = await complete();

    expect(result).toEqual({ status: "created", invoiceId: "inv_1", sent: true });
    expect(m.invoiceUpdateMany).toHaveBeenCalledWith({
      where: { id: "inv_1", autopayStatus: "scheduled" },
      data: { autopayStatus: "none" },
    });
    expect(payLinkSends()).toHaveLength(1);
  });
});
