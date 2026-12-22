// Corrections track: the quote writers re-check status under a lock, so a
// customer who accepts mid-edit keeps the quote they accepted.
import { beforeEach, describe, expect, it, vi } from "vitest";

const tx = vi.hoisted(() => ({
  quote: { updateMany: vi.fn(), update: vi.fn() },
  quoteLineItem: { deleteMany: vi.fn() },
  auditLog: { create: vi.fn() },
}));
const prisma = vi.hoisted(() => ({
  providerProfile: { findUnique: vi.fn() },
  quote: { findFirst: vi.fn() },
  customer: { findFirst: vi.fn() },
  $transaction: vi.fn(async (fn: (t: typeof tx) => unknown) => fn(tx)),
}));
vi.mock("@/records/lib/prisma", () => ({ prisma }));

import { updateQuoteDraftForUser, withdrawQuoteForProvider } from "@/records/lib/quotes/write";

const QUOTE = { id: "q-1", status: "sent", token: "qtok", customerId: "c-1" };

beforeEach(() => {
  vi.clearAllMocks();
  prisma.providerProfile.findUnique.mockResolvedValue({ id: "pp-1" });
  prisma.quote.findFirst.mockResolvedValue(QUOTE);
  prisma.customer.findFirst.mockResolvedValue({ id: "c-2" });
  tx.quote.updateMany.mockResolvedValue({ count: 1 });
});

describe("withdrawQuoteForProvider", () => {
  const input = { providerProfileId: "pp-1", actorUserId: "u-1", quoteId: "q-1", reason: "dup", via: "Vinny" };

  it("withdraws only while the quote is still open", async () => {
    const res = await withdrawQuoteForProvider(input);
    expect(res).toMatchObject({ ok: true, withdrawn: true, quote: { status: "withdrawn" } });
    expect(tx.quote.updateMany.mock.calls[0]![0].where.status).toEqual({ in: ["draft", "sent", "viewed"] });
    expect(tx.auditLog.create).toHaveBeenCalled();
  });

  it("leaves a quote the customer accepted at the same moment alone", async () => {
    tx.quote.updateMany.mockResolvedValue({ count: 0 });
    const res = await withdrawQuoteForProvider(input);
    expect(res).toMatchObject({ ok: false, status: 409 });
    expect(tx.auditLog.create).not.toHaveBeenCalled();
  });
});

describe("updateQuoteDraftForUser (agents, allowSent)", () => {
  it("refuses to move a sent quote to another customer", async () => {
    const res = await updateQuoteDraftForUser("u-1", "q-1", { customerId: "c-2" }, { allowSent: true });
    expect(res.status).toBe(400);
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it("saves nothing when the quote stopped being open mid-edit", async () => {
    tx.quote.updateMany.mockResolvedValue({ count: 0 });
    const res = await updateQuoteDraftForUser("u-1", "q-1", { notes: "new" }, { allowSent: true });
    expect(res.status).toBe(409);
    expect(tx.quote.update).not.toHaveBeenCalled();
  });

  it("edits an open sent quote in place", async () => {
    const res = await updateQuoteDraftForUser("u-1", "q-1", { notes: "new" }, { allowSent: true });
    expect(res.status).toBe(200);
    expect(tx.quote.update).toHaveBeenCalledWith(expect.objectContaining({ where: { id: "q-1" } }));
  });
});
