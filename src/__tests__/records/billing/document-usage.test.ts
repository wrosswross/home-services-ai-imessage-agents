import { beforeEach, describe, expect, it, vi } from "vitest";

const cycle = {
  id: "p1",
  tier: "FREE",
  usageCycleStart: new Date("2026-09-01T00:00:00.000Z"),
  estimatesUsedThisMonth: 10,
  invoicesUsedThisMonth: 2,
  vinnyUsedThisMonth: 0,
};
vi.mock("@/records/lib/usage-cycle", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/records/lib/usage-cycle")>();
  return { ...actual, ensureUsageCycleCurrentFor: vi.fn(async () => cycle) };
});

const providerUpdate = vi.fn((args: unknown) => ({ kind: "provider", args }));
const quoteUpdate = vi.fn((args: unknown) => ({ kind: "quote", args }));
const invoiceUpdate = vi.fn((args: unknown) => ({ kind: "invoice", args }));
const transaction = vi.fn(async (ops: unknown[]) => ops);
vi.mock("@/records/lib/prisma", () => ({
  prisma: {
    providerProfile: { update: (a: unknown) => providerUpdate(a) },
    quote: { update: (a: unknown) => quoteUpdate(a) },
    invoice: { update: (a: unknown) => invoiceUpdate(a) },
    $transaction: (ops: unknown[]) => transaction(ops),
  },
}));

vi.mock("@/records/lib/tier/beta", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/records/lib/tier/beta")>();
  return { ...actual, isBetaMode: () => false };
});

import { checkDocumentCap, claimDocumentUsageOnSend } from "@/records/lib/billing/document-usage";

const free = { tier: "FREE" as const, planSource: null };
const lite = { tier: "GROWTH" as const, planSource: "stripe" };

beforeEach(() => {
  vi.clearAllMocks();
  cycle.estimatesUsedThisMonth = 10;
  cycle.invoicesUsedThisMonth = 2;
});

describe("checkDocumentCap", () => {
  it("is over the cap at 10 quotes on Free", async () => {
    const cap = await checkDocumentCap("quote", "p1", free);
    expect(cap).toMatchObject({ withinCap: false, used: 10 });
  });

  it("has room for a 3rd invoice on Free", async () => {
    expect((await checkDocumentCap("invoice", "p1", free)).withinCap).toBe(true);
  });

  it("never caps Lite", async () => {
    expect((await checkDocumentCap("quote", "p1", lite)).withinCap).toBe(true);
  });
});

describe("claimDocumentUsageOnSend", () => {
  it("lets a document that already counted through without counting again", async () => {
    const result = await claimDocumentUsageOnSend({
      kind: "quote",
      providerProfileId: "p1",
      access: free,
      document: { id: "q1", usageCountedAt: new Date(), customerName: "Maya Chen" },
    });
    expect(result).toEqual({ ok: true });
    expect(transaction).not.toHaveBeenCalled();
  });

  it("refuses an uncounted draft past the cap with the upgrade payload", async () => {
    const result = await claimDocumentUsageOnSend({
      kind: "quote",
      providerProfileId: "p1",
      access: free,
      document: { id: "q1", usageCountedAt: null, customerName: "Maya Chen" },
    });
    expect(result).toEqual({
      ok: false,
      upgrade: {
        reason: "quote_cap",
        used: 10,
        included: 10,
        resetsOn: "2026-10-01T00:00:00.000Z",
        subjectName: "Maya Chen",
        documentId: "q1",
      },
    });
    expect(transaction).not.toHaveBeenCalled();
  });

  it("counts an uncounted draft once there's room, and stamps it", async () => {
    cycle.estimatesUsedThisMonth = 3;
    const result = await claimDocumentUsageOnSend({
      kind: "quote",
      providerProfileId: "p1",
      access: free,
      document: { id: "q1", usageCountedAt: null, customerName: "Maya Chen" },
    });
    expect(result).toEqual({ ok: true });
    expect(providerUpdate).toHaveBeenCalledWith({
      where: { id: "p1" },
      data: { estimatesUsedThisMonth: { increment: 1 } },
    });
    expect(quoteUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: "q1" }, data: { usageCountedAt: expect.any(Date) } }),
    );
  });

  it("counts invoices against the invoice counter", async () => {
    await claimDocumentUsageOnSend({
      kind: "invoice",
      providerProfileId: "p1",
      access: free,
      document: { id: "i1", usageCountedAt: null, customerName: null },
    });
    expect(providerUpdate).toHaveBeenCalledWith({
      where: { id: "p1" },
      data: { invoicesUsedThisMonth: { increment: 1 } },
    });
    expect(invoiceUpdate).toHaveBeenCalled();
  });
});
