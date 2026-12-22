// Corrections edit in place; voids keep the record.
import { describe, it, expect, vi, beforeEach } from "vitest";

const mocks = vi.hoisted(() => ({
  findOpen: vi.fn(),
  patchInvoice: vi.fn(),
  voidInvoice: vi.fn(),
}));

vi.mock("@/lib/provider/open-invoices", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/provider/open-invoices")>()),
  findOpenInvoices: mocks.findOpen,
}));
vi.mock("@/lib/village/records-client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/village/records-client")>()),
  patchInvoice: mocks.patchInvoice,
  voidInvoice: mocks.voidInvoice,
}));
vi.mock("@/lib/documents/document-delivery", () => ({
  buildDocumentPublicUrl: (_kind: string, token: string) => `https://village.example.com/invoices/${token}`,
}));
vi.mock("@/lib/context", () => ({
  requireCtx: vi.fn(() => ({
    tenantId: "tenant-G",
    conversationId: "conv-garcia",
    mode: "provider_dm",
    channel: "sms",
    actorId: "actor-1",
    role: "provider",
    participants: [],
    scopedToProviderProfileId: null,
  })),
}));

import { updateInvoice } from "@/lib/tools/provider/update-invoice";
import { voidInvoice } from "@/lib/tools/provider/void-invoice";

type Handler = { handler: (i: unknown, o: unknown) => Promise<string> };
const update = (updateInvoice as Handler).handler;
const voidIt = (voidInvoice as Handler).handler;

const row = (n: string, name: string, cents: number) => ({
  id: `id-${n}`,
  invoiceNumber: n,
  customerName: name,
  status: "draft",
  totalCents: cents,
  createdAt: new Date("2026-11-19T15:00:00.000Z"),
});

const summary = (n: string, name: string, cents: number) => ({
  id: `id-${n}`,
  invoiceNumber: n,
  status: "draft",
  totalCents: cents,
  tipCents: 0,
  customerName: name,
  token: `tok-${n}`,
});

beforeEach(() => vi.clearAllMocks());

describe("update_invoice", () => {
  it("'Alan is $65, Rachid $75' edits the two existing invoices; numbers stay", async () => {
    mocks.findOpen.mockImplementation(async (_t: string, q: { customerName?: string }) =>
      q.customerName === "Alan" ? [row("INV-0005", "Alan", 6000)] : [row("INV-0006", "Rachid", 7000)],
    );
    mocks.patchInvoice.mockImplementation(async (_t: string, id: string, patch: { lineItems: Array<{ unitPriceCents: number }> }) => ({
      ok: true,
      status: 200,
      replayed: false,
      changed: ["lineItems"],
      beforeTotalCents: null,
      invoice: summary(id.replace("id-", ""), id.includes("0005") ? "Alan" : "Rachid", patch.lineItems[0]!.unitPriceCents),
    }));

    const alan = await update({ customerName: "Alan", lineItems: [{ name: "Labor", unitPriceCents: 6500, quantity: 1 }] }, {});
    const rachid = await update({ customerName: "Rachid", lineItems: [{ name: "Labor", unitPriceCents: 7500, quantity: 1 }] }, {});

    expect(mocks.patchInvoice.mock.calls.map((c) => c[1])).toEqual(["id-INV-0005", "id-INV-0006"]);
    expect(alan).toContain("Updated INV-0005 for Alan: now $65. Same number and link.");
    expect(rachid).toContain("Updated INV-0006 for Rachid: now $75.");
  });

  it("asks which one when the customer has two open invoices", async () => {
    mocks.findOpen.mockResolvedValue([row("VLG-0031", "Sandra Turley", 10000), row("VLG-0036", "Sandra Turley", 8500)]);
    const out = await update({ customerName: "Sandra", tipCents: 500 }, {});
    expect(out).toMatch(/^ASK FIRST: nothing was changed/);
    expect(out).toContain("VLG-0031 ($100 draft from Nov 19)");
    expect(mocks.patchInvoice).not.toHaveBeenCalled();
  });
});

describe("void_invoice", () => {
  it("voids the named duplicate and says the customer was not told", async () => {
    mocks.findOpen.mockResolvedValue([row("VLG-0034", "Georgia", 31000)]);
    mocks.voidInvoice.mockResolvedValue({
      ok: true,
      status: 200,
      replayed: false,
      voided: true,
      invoice: { ...summary("VLG-0034", "Georgia", 31000), status: "cancelled" },
    });
    const out = await voidIt({ invoiceNumber: "VLG-0034", reason: "duplicate of VLG-0032" }, {});
    expect(mocks.voidInvoice).toHaveBeenCalledWith("tenant-G", "id-VLG-0034", "duplicate of VLG-0032", expect.any(String));
    expect(out).toMatch(/^OK: Voided VLG-0034/);
    expect(out).toContain("The customer was not told.");
  });
});
