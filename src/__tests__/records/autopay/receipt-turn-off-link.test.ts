// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  invoiceFindFirst: vi.fn(),
  commsFetch: vi.fn(),
}));

vi.mock("@/records/lib/prisma", () => ({
  prisma: {
    invoice: {
      findFirst: (args: { orderBy?: unknown }) =>
        args.orderBy ? Promise.resolve({ id: "inv-1" }) : m.invoiceFindFirst(args),
      count: () => Promise.resolve(1),
    },
  },
}));
vi.mock("@/records/lib/notifications", () => ({ createNotification: vi.fn(async () => ({ id: "n" })) }));
vi.mock("@/records/lib/comms/server", () => ({
  CommsNotConfiguredError: class extends Error {},
  signedCommsFetchWithRetry: m.commsFetch,
}));

import { recordInvoicePaid } from "@/records/lib/invoices/record-invoice-paid";

const CUSTOMER_ID = "11111111-1111-4111-8111-111111111111";
const AGREEMENT_ID = "33333333-3333-4333-8333-333333333333";

function paidInvoice(over: Record<string, unknown> = {}) {
  return {
    id: "inv-1",
    invoiceNumber: "VLG-1",
    providerProfileId: "prov-1",
    customerName: "Dana",
    totalCents: 4000,
    tipCents: 0,
    paymentSource: "stripe",
    paidAt: new Date("2026-11-27T15:00:00Z"),
    status: "paid",
    autopayStatus: "succeeded",
    customerId: CUSTOMER_ID,
    serviceAgreementId: AGREEMENT_ID,
    providerProfile: { userId: "user-1" },
    lineItems: [{ name: "Mowing" }],
    ...over,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("COMMS_INTERNAL_SECRET", "s".repeat(40));
  vi.stubEnv("NEXT_PUBLIC_SITE_URL", "https://village.example.com");
  m.commsFetch.mockResolvedValue(new Response("{}", { status: 202 }));
});
afterEach(() => vi.unstubAllEnvs());

function lastBody() {
  const [, , init] = m.commsFetch.mock.calls.at(-1)!;
  return JSON.parse(init.body) as Record<string, unknown>;
}

function sentBody() {
  const [, path, init] = m.commsFetch.mock.calls[0]!;
  expect(path).toBe("/api/inbox/invoice-paid");
  return JSON.parse(init.body) as Record<string, unknown>;
}

describe("receipt for an automatic charge", () => {
  it("carries the turn-off link to the comms receipt", async () => {
    m.invoiceFindFirst.mockResolvedValue(paidInvoice());
    await recordInvoicePaid("inv-1");
    expect(sentBody().autopayOffUrl).toMatch(
      /^https:\/\/village\.example\.com\/autopay-off\/[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/,
    );
  });

  it("names the card autopay charged, so the receipt is the visit's one text", async () => {
    m.invoiceFindFirst.mockResolvedValue(paidInvoice());
    await recordInvoicePaid("inv-1", undefined, { autopayCardLast4: "4242" });
    expect(sentBody()).toMatchObject({ autopayCardLast4: "4242" });
    expect(sentBody()).not.toHaveProperty("customerMessage");
  });

  // The autopay receipt says exactly what the card was charged, never a
  // cash tip recorded on the side, so the hop carries the PaymentIntent amount.
  it("passes what the card was charged for an automatic charge, and only then", async () => {
    m.invoiceFindFirst.mockResolvedValue(paidInvoice());
    await recordInvoicePaid("inv-1", undefined, {
      autopayCardLast4: "4242",
      autopayChargedCents: 15000,
    });
    expect(lastBody()).toMatchObject({ autopayCardLast4: "4242", autopayChargedCents: 15000 });

    m.invoiceFindFirst.mockResolvedValue(paidInvoice({ autopayStatus: "none" }));
    await recordInvoicePaid("inv-1", undefined, { autopayChargedCents: 15000 });
    expect(lastBody()).not.toHaveProperty("autopayChargedCents");
  });

  it("drops a charged amount that isn't whole positive cents", async () => {
    m.invoiceFindFirst.mockResolvedValue(paidInvoice());
    for (const autopayChargedCents of [0, -5, 150.5, null]) {
      await recordInvoicePaid("inv-1", undefined, { autopayChargedCents });
      expect(lastBody()).not.toHaveProperty("autopayChargedCents");
    }
  });

  it("throws when the hop for an automatic charge's receipt fails, so the caller retries", async () => {
    m.invoiceFindFirst.mockResolvedValue(paidInvoice());
    vi.spyOn(console, "error").mockImplementation(() => {});
    m.commsFetch.mockRejectedValueOnce(new Error("comms 503"));
    await expect(
      recordInvoicePaid("inv-1", undefined, { autopayCardLast4: "4242" }),
    ).rejects.toThrow("autopay receipt hop failed");
    m.commsFetch.mockResolvedValueOnce(new Response("{}", { status: 400 }));
    await expect(recordInvoicePaid("inv-1")).rejects.toThrow("autopay receipt hop failed");
  });

  it("a failed hop for a pay-link payment is only logged, as before", async () => {
    m.invoiceFindFirst.mockResolvedValue(paidInvoice({ autopayStatus: "none" }));
    vi.spyOn(console, "error").mockImplementation(() => {});
    m.commsFetch.mockRejectedValueOnce(new Error("comms 503"));
    await expect(recordInvoicePaid("inv-1")).resolves.toEqual({ id: "n" });
  });

  it("a pay-link or cash payment gets no turn-off link and no card", async () => {
    m.invoiceFindFirst.mockResolvedValue(paidInvoice({ autopayStatus: "none" }));
    await recordInvoicePaid("inv-1", undefined, { autopayCardLast4: "4242" });
    expect(sentBody()).not.toHaveProperty("autopayOffUrl");
    expect(sentBody()).not.toHaveProperty("autopayCardLast4");
  });
});
