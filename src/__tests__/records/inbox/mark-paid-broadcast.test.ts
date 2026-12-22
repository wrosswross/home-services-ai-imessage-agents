import { beforeEach, describe, expect, it, vi } from "vitest";
import { requireDefined } from "@/records/lib/assert";

const invoiceFindUnique = vi.fn();
const invoiceUpdate = vi.fn();
const conversationFindFirst = vi.fn();
const conversationUpdate = vi.fn();
const smsCreate = vi.fn();
const recordInvoicePaid = vi.fn();
const getUser = vi.fn();

vi.mock("@/records/lib/prisma", () => ({
  prisma: {
    invoice: { findUnique: invoiceFindUnique, update: invoiceUpdate },
    messagingConversation: {
      findFirst: conversationFindFirst,
      update: conversationUpdate,
    },
    smsMessage: { create: smsCreate },
  },
}));

vi.mock("@/records/lib/invoices/record-invoice-paid", () => ({
  recordInvoicePaid,
}));

vi.mock("@/records/lib/supabase/server", () => ({
  createClient: async () => ({ auth: { getUser } }),
}));

describe("POST /api/invoices/public/[token]/mark-paid", () => {
  beforeEach(() => {
    vi.resetModules();
    [
      invoiceFindUnique,
      invoiceUpdate,
      conversationFindFirst,
      conversationUpdate,
      smsCreate,
      recordInvoicePaid,
      getUser,
    ].forEach((m) => m.mockReset());
    // Default: the signed-in owning provider (providerProfile.userId "u1").
    getUser.mockResolvedValue({ data: { user: { id: "u1" } } });
  });

  it("returns 401 for a signed-out visitor holding the invoice link", async () => {
    getUser.mockResolvedValueOnce({ data: { user: null } });
    const { POST } = await import("@/app/api/invoices/public/[token]/mark-paid/route");
    const res = await POST(new Request("http://localhost") as never, {
      params: Promise.resolve({ token: "tok" }),
    });
    expect(res.status).toBe(401);
    expect(invoiceFindUnique).not.toHaveBeenCalled();
    expect(invoiceUpdate).not.toHaveBeenCalled();
  });

  it("returns 403 when the signed-in user does not own the invoice", async () => {
    getUser.mockResolvedValueOnce({ data: { user: { id: "someone-else" } } });
    invoiceFindUnique.mockResolvedValueOnce({
      id: "inv1",
      status: "sent",
      providerProfile: { id: "p1", userId: "u1", externalPhone: "+19999" },
    });
    const { POST } = await import("@/app/api/invoices/public/[token]/mark-paid/route");
    const res = await POST(new Request("http://localhost") as never, {
      params: Promise.resolve({ token: "tok" }),
    });
    expect(res.status).toBe(403);
    expect(invoiceUpdate).not.toHaveBeenCalled();
    expect(recordInvoicePaid).not.toHaveBeenCalled();
  });

  it("returns 404 on unknown token", async () => {
    invoiceFindUnique.mockResolvedValueOnce(null);
    const { POST } = await import("@/app/api/invoices/public/[token]/mark-paid/route");
    const res = await POST(new Request("http://localhost") as never, {
      params: Promise.resolve({ token: "missing" }),
    });
    expect(res.status).toBe(404);
  });

  it("returns 409 when re-marking an already-paid invoice", async () => {
    invoiceFindUnique.mockResolvedValueOnce({
      id: "inv1",
      status: "paid",
      providerProfile: { id: "p1", userId: "u1", externalPhone: "+19999" },
    });
    const { POST } = await import("@/app/api/invoices/public/[token]/mark-paid/route");
    const res = await POST(new Request("http://localhost") as never, {
      params: Promise.resolve({ token: "tok" }),
    });
    expect(res.status).toBe(409);
  });

  it("returns 409 for a draft receipt that already has paidAt", async () => {
    invoiceFindUnique.mockResolvedValueOnce({
      id: "inv1",
      status: "draft",
      paidAt: new Date("2026-07-27T14:00:00.000Z"),
      providerProfile: { id: "p1", userId: "u1", externalPhone: "+19999" },
    });
    const { POST } = await import("@/app/api/invoices/public/[token]/mark-paid/route");
    const res = await POST(new Request("http://localhost") as never, {
      params: Promise.resolve({ token: "tok" }),
    });
    expect(res.status).toBe(409);
    expect(invoiceUpdate).not.toHaveBeenCalled();
  });

  it("broadcasts a system_invoice paid message into the linked thread", async () => {
    invoiceFindUnique.mockResolvedValueOnce({
      id: "inv1",
      token: "tok",
      status: "sent",
      invoiceNumber: "VLG-0001",
      customerName: "Ada",
      customerPhone: "+15555",
      customerAddress: "Elm Street 68A",
      totalCents: 5500,
      providerProfile: { id: "p1", userId: "u1", externalPhone: "+19999" },
    });
    invoiceUpdate.mockResolvedValueOnce({
      id: "inv1",
      status: "paid",
      invoiceNumber: "VLG-0001",
    });
    conversationFindFirst.mockResolvedValueOnce({ id: "conv1" });
    smsCreate.mockResolvedValueOnce({});

    const { POST } = await import("@/app/api/invoices/public/[token]/mark-paid/route");
    const res = await POST(new Request("http://localhost") as never, {
      params: Promise.resolve({ token: "tok" }),
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      success: true,
      invoice: { id: "inv1", status: "paid", invoiceNumber: "VLG-0001" },
    });
    expect(recordInvoicePaid).toHaveBeenCalledWith("inv1");
    const smsArgs = requireDefined(smsCreate.mock.calls[0])[0];
    expect(smsArgs.data.kind).toBe("invoice");
    expect(smsArgs.data.systemPayload.status).toBe("paid");
    expect(smsArgs.data.systemPayload).toEqual(
      expect.objectContaining({
        customerName: "Ada",
        customerAddress: "Elm Street 68A",
      }),
    );
    expect(conversationUpdate).toHaveBeenCalledWith({
      where: { id: "conv1" },
      data: { updatedAt: expect.any(Date) },
    });
  });

  it("skips broadcast when no conversation matches the customer phone", async () => {
    invoiceFindUnique.mockResolvedValueOnce({
      id: "inv1",
      token: "tok",
      status: "sent",
      invoiceNumber: "VLG-0001",
      customerName: "Ada",
      customerPhone: "+15555",
      totalCents: 5500,
      providerProfile: { id: "p1", userId: "u1", externalPhone: "+19999" },
    });
    invoiceUpdate.mockResolvedValueOnce({});
    conversationFindFirst.mockResolvedValueOnce(null);

    const { POST } = await import("@/app/api/invoices/public/[token]/mark-paid/route");
    const res = await POST(new Request("http://localhost") as never, {
      params: Promise.resolve({ token: "tok" }),
    });
    expect(res.status).toBe(200);
    expect(smsCreate).not.toHaveBeenCalled();
  });
});
