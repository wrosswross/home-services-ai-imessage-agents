// @vitest-environment node

import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const h = vi.hoisted(() => ({
  findConnection: vi.fn(),
  load: vi.fn(),
  setUnsent: vi.fn(),
  mirror: vi.fn(),
}));

vi.mock("@/records/lib/prisma", () => ({
  prisma: { quickBooksConnection: { findUnique: h.findConnection } },
}));
vi.mock("@/records/lib/quickbooks/sync-events", () => ({
  loadLastEvents: h.load,
  setNeedsYouUnsent: h.setUnsent,
}));
vi.mock("@/records/lib/quickbooks/needs-you", () => ({ mirrorQuickBooksEvent: h.mirror }));

import { resolveQuickBooksItemsForCancelledInvoice } from "@/records/lib/quickbooks/cancelled-invoice";

const PROFILE = "prov-1";

beforeEach(() => {
  vi.clearAllMocks();
  h.findConnection.mockResolvedValue({ id: "conn-1" });
  h.mirror.mockResolvedValue(true);
});

describe("resolveQuickBooksItemsForCancelledInvoice", () => {
  it("resolves the Needs You items of a held invoice the owner cancelled", async () => {
    h.load.mockResolvedValue(
      new Map([
        ["invoice:inv-1", { id: "ev-1", status: "needs_owner", errorCode: "customer_pick" }],
      ]),
    );
    await resolveQuickBooksItemsForCancelledInvoice(PROFILE, "inv-1");
    expect(h.load).toHaveBeenCalledWith("conn-1", ["inv-1"]);
    expect(h.mirror).toHaveBeenCalledWith(PROFILE, { kind: "resolved", invoiceId: "inv-1" });
    expect(h.setUnsent).toHaveBeenCalledWith(["ev-1"], false);
  });

  it("marks the hold unsent when comms is down, so the next pass resolves it", async () => {
    h.load.mockResolvedValue(
      new Map([["invoice:inv-1", { id: "ev-1", status: "failed", errorCode: "610" }]]),
    );
    h.mirror.mockResolvedValue(false);
    await resolveQuickBooksItemsForCancelledInvoice(PROFILE, "inv-1");
    expect(h.setUnsent).toHaveBeenCalledWith(["ev-1"], true);
  });

  it("sends nothing for an invoice on no item", async () => {
    h.load.mockResolvedValue(
      new Map([["invoice:inv-1", { id: "ev-1", status: "sent", errorCode: null }]]),
    );
    await resolveQuickBooksItemsForCancelledInvoice(PROFILE, "inv-1");
    h.findConnection.mockResolvedValueOnce(null);
    await resolveQuickBooksItemsForCancelledInvoice(PROFILE, "inv-1");
    expect(h.mirror).not.toHaveBeenCalled();
    expect(h.setUnsent).not.toHaveBeenCalled();
  });

  it("sends the resolve comms never got after the invoice went", async () => {
    h.load.mockResolvedValue(
      new Map([
        ["invoice:inv-1", { id: "ev-3", status: "sent", errorCode: null, needsYouUnsent: true }],
      ]),
    );
    await resolveQuickBooksItemsForCancelledInvoice(PROFILE, "inv-1");
    expect(h.mirror).toHaveBeenCalledWith(PROFILE, { kind: "resolved", invoiceId: "inv-1" });
  });

  it("never throws, so a cancel never fails over QuickBooks", async () => {
    h.findConnection.mockRejectedValue(new Error("db down"));
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    await expect(
      resolveQuickBooksItemsForCancelledInvoice(PROFILE, "inv-1"),
    ).resolves.toBeUndefined();
    error.mockRestore();
  });
});
