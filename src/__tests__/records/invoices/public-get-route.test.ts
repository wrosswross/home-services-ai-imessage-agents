import { beforeEach, describe, expect, it, vi } from "vitest";

// Bug: public invoice pages returned raw provider photo URLs and raw invoice
// photo URLs. Stored photo URLs are Supabase signed URLs that can expire
// (older rows used a short TTL), so the anonymous homeowner viewing this page
// saw a broken image. The route must re-sign on read, same as the storefront.
const invoiceFindUnique = vi.fn();
const invoiceUpdate = vi.fn();
const getUser = vi.fn();
const resolvePhotoUrl = vi.fn(async (u: string | null) => u);

vi.mock("@/records/lib/prisma", () => ({
  prisma: {
    invoice: { findUnique: invoiceFindUnique, updateMany: invoiceUpdate },
  },
}));

const claimUsage = vi.fn(async () => ({ ok: true }));
vi.mock("@/records/lib/billing/document-usage", () => ({ claimDocumentUsageOnSend: claimUsage }));
vi.mock("@/records/lib/tier/provider-access", () => ({ getProviderPlanAccess: vi.fn(async () => ({})) }));

vi.mock("@/records/lib/supabase/server", () => ({
  createClient: async () => ({ auth: { getUser } }),
}));

vi.mock("@/records/lib/storage/resolve-photo-url", () => ({
  resolvePhotoUrl: (u: string | null) => resolvePhotoUrl(u),
}));

function getReq() {
  return new Request("http://localhost/api/invoices/public/tok123") as never;
}

const params = { params: Promise.resolve({ token: "tok123" }) };

function baseInvoice(overrides: Record<string, unknown> = {}) {
  return {
    id: "inv1",
    invoiceNumber: "INV-0001",
    token: "tok123",
    status: "sent",
    viewedAt: null,
    customerName: "Jane Doe",
    customerEmail: "jane@example.com",
    customerAddress: "1 Main St",
    subtotalCents: 10000,
    serviceFeeCents: 400,
    totalCents: 10400,
    tipCents: 0,
    notes: null,
    sentAt: new Date("2026-01-01T00:00:00Z"),
    paidAt: null,
    createdAt: new Date("2026-01-01T00:00:00Z"),
    lineItems: [],
    photos: [
      {
        id: "ph1",
        fileUrl: "https://x/job-photo-stale",
        fileName: "a.jpg",
        caption: null,
        sortOrder: 0,
      },
    ],
    providerProfile: {
      profilePhotoUrl: "https://x/profile-stale",
      slug: "joe-smith",
      storefrontEnabled: true,
      stripeConnectId: null,
      userId: "owner1",
      businessName: "Smith Lawn Care",
      timezone: "America/Chicago",
      user: { firstName: "Joe", lastName: "Smith" },
    },
    ...overrides,
  };
}

describe("GET /api/invoices/public/[token] — re-signs provider + job photos", () => {
  beforeEach(() => {
    vi.resetModules();
    [invoiceFindUnique, invoiceUpdate, getUser, resolvePhotoUrl].forEach((m) => m.mockReset());
    invoiceUpdate.mockResolvedValue({ count: 1 });
    claimUsage.mockReset();
    claimUsage.mockResolvedValue({ ok: true });
    getUser.mockResolvedValue({ data: { user: null } });
    resolvePhotoUrl.mockImplementation(async (u: string | null) =>
      u ? u.replace("stale", "fresh") : null,
    );
  });

  it("re-signs providerPhotoUrl and photos[].fileUrl through resolvePhotoUrl", async () => {
    invoiceFindUnique.mockResolvedValueOnce(baseInvoice());
    invoiceUpdate.mockResolvedValueOnce({ count: 1 });

    const { GET } = await import("@/app/api/invoices/public/[token]/route");
    const res = await GET(getReq(), params);

    expect(res.status).toBe(200);
    expect(resolvePhotoUrl).toHaveBeenCalledWith("https://x/profile-stale");
    expect(resolvePhotoUrl).toHaveBeenCalledWith("https://x/job-photo-stale");
    const body = await res.json();
    expect(body.providerPhotoUrl).toBe("https://x/profile-fresh");
    expect(body.providerStorefrontSlug).toBe("joe-smith");
    expect(body.photos).toEqual([
      expect.objectContaining({ id: "ph1", fileUrl: "https://x/job-photo-fresh" }),
    ]);
  });

  it("returns null providerPhotoUrl when the provider has none", async () => {
    invoiceFindUnique.mockResolvedValueOnce(
      baseInvoice({
        providerProfile: {
          profilePhotoUrl: null,
          slug: null,
          storefrontEnabled: false,
          stripeConnectId: null,
          userId: "owner1",
          user: { firstName: "Joe", lastName: "Smith" },
        },
      }),
    );
    invoiceUpdate.mockResolvedValueOnce({ count: 1 });

    const { GET } = await import("@/app/api/invoices/public/[token]/route");
    const res = await GET(getReq(), params);

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.providerPhotoUrl).toBeNull();
  });

  it("returns 404 for an unknown token", async () => {
    invoiceFindUnique.mockResolvedValueOnce(null);
    const { GET } = await import("@/app/api/invoices/public/[token]/route");
    const res = await GET(getReq(), params);
    expect(res.status).toBe(404);
    expect(resolvePhotoUrl).not.toHaveBeenCalled();
  });

  it("tells the page when the card on file is being charged, so it hides tip and Pay", async () => {
    invoiceFindUnique.mockResolvedValueOnce(baseInvoice({ autopayStatus: "scheduled" }));
    const { GET } = await import("@/app/api/invoices/public/[token]/route");
    expect((await (await GET(getReq(), params)).json()).autopayPending).toBe(true);

    invoiceFindUnique.mockResolvedValueOnce(baseInvoice({ autopayStatus: "failed" }));
    expect((await (await GET(getReq(), params)).json()).autopayPending).toBe(false);
  });

  // Declined, next try days away. The customer sees the normal
  // payable page (Pay with another card), not "will be charged".
  it("a visit waiting to retry after a decline is payable, not pending", async () => {
    invoiceFindUnique.mockResolvedValueOnce(
      baseInvoice({
        autopayStatus: "scheduled",
        autopayAttemptCount: 1,
        autopayLastDeclineCode: "insufficient_funds",
        autopayNextAttemptAt: new Date(Date.now() + 2 * 86_400_000),
      }),
    );
    const { GET } = await import("@/app/api/invoices/public/[token]/route");
    const body = await (await GET(getReq(), params)).json();
    expect(body.autopayPending).toBe(false);
  });

  it("labels the document with the business name and provider time zone", async () => {
    invoiceFindUnique.mockResolvedValueOnce(baseInvoice());
    invoiceUpdate.mockResolvedValueOnce({ count: 1 });

    const { GET } = await import("@/app/api/invoices/public/[token]/route");
    const body = await (await GET(getReq(), params)).json();

    expect(body.providerName).toBe("Smith Lawn Care");
    expect(body.providerTimeZone).toBe("America/Chicago");
  });

  it("falls back to the owner's name when there is no business name", async () => {
    const base = baseInvoice();
    invoiceFindUnique.mockResolvedValueOnce({
      ...base,
      providerProfile: { ...base.providerProfile, businessName: null },
    });
    invoiceUpdate.mockResolvedValueOnce({ count: 1 });

    const { GET } = await import("@/app/api/invoices/public/[token]/route");
    const body = await (await GET(getReq(), params)).json();

    expect(body.providerName).toBe("Joe Smith");
  });

  it("marks a sent invoice viewed when a customer opens it", async () => {
    invoiceFindUnique.mockResolvedValueOnce(baseInvoice());
    invoiceUpdate.mockResolvedValueOnce({ count: 1 });

    const { GET } = await import("@/app/api/invoices/public/[token]/route");
    const body = await (await GET(getReq(), params)).json();

    expect(invoiceUpdate).toHaveBeenCalledWith({
      where: { id: "inv1", status: "sent", viewedAt: null },
      data: { status: "viewed", viewedAt: expect.any(Date) },
    });
    expect(body.status).toBe("viewed");
    expect(body.isOwner).toBe(false);
  });

  it("does not mark viewed when the owning provider previews their own link", async () => {
    getUser.mockResolvedValue({ data: { user: { id: "owner1" } } });
    invoiceFindUnique.mockResolvedValueOnce(baseInvoice());

    const { GET } = await import("@/app/api/invoices/public/[token]/route");
    const body = await (await GET(getReq(), params)).json();

    expect(invoiceUpdate).not.toHaveBeenCalled();
    expect(body.status).toBe("sent");
    expect(body.viewedAt).toBeNull();
    expect(body.isOwner).toBe(true);
  });

  describe("a draft the owner shared counts as sent", () => {
    it("a customer opening a draft marks it sent (owner_shared) and viewed", async () => {
      invoiceFindUnique.mockResolvedValueOnce(
        baseInvoice({ status: "draft", sentAt: null, usageCountedAt: new Date() }),
      );

      const { GET } = await import("@/app/api/invoices/public/[token]/route");
      const body = await (await GET(getReq(), params)).json();

      expect(invoiceUpdate).toHaveBeenCalledWith({
        where: { id: "inv1", status: "draft" },
        data: {
          status: "viewed",
          sentAt: expect.any(Date),
          viewedAt: expect.any(Date),
          sentVia: "owner_shared",
        },
      });
      expect(body.status).toBe("viewed");
      expect(body.sentAt).not.toBeNull();
    });

    it("a ?preview=1 link (the one Vinny gives the owner) leaves the draft alone", async () => {
      invoiceFindUnique.mockResolvedValueOnce(baseInvoice({ status: "draft", sentAt: null }));

      const { GET } = await import("@/app/api/invoices/public/[token]/route");
      const req = new Request("http://localhost/api/invoices/public/tok123?preview=1") as never;
      const body = await (await GET(req, params)).json();

      expect(invoiceUpdate).not.toHaveBeenCalled();
      expect(body.status).toBe("draft");
      expect(body.isPreview).toBe(true);
    });

    it("the signed-in owner opening the clean link leaves the draft alone", async () => {
      getUser.mockResolvedValue({ data: { user: { id: "owner1" } } });
      invoiceFindUnique.mockResolvedValueOnce(baseInvoice({ status: "draft", sentAt: null }));

      const { GET } = await import("@/app/api/invoices/public/[token]/route");
      const body = await (await GET(getReq(), params)).json();

      expect(invoiceUpdate).not.toHaveBeenCalled();
      expect(body.status).toBe("draft");
    });

    it("a draft past the Free cap stays a draft instead of going over it", async () => {
      claimUsage.mockResolvedValueOnce({ ok: false, upgrade: {} } as never);
      invoiceFindUnique.mockResolvedValueOnce(
        baseInvoice({ status: "draft", sentAt: null, usageCountedAt: null }),
      );

      const { GET } = await import("@/app/api/invoices/public/[token]/route");
      const body = await (await GET(getReq(), params)).json();

      // The winning view is set back to a draft once the cap refuses it.
      expect(invoiceUpdate).toHaveBeenLastCalledWith({
        where: { id: "inv1", status: "viewed", sentVia: "owner_shared" },
        data: { status: "draft", sentAt: null, viewedAt: null, sentVia: null },
      });
      expect(body.status).toBe("draft");
    });

    it("only the view that wins the draft-to-viewed update claims usage", async () => {
      invoiceUpdate.mockResolvedValueOnce({ count: 0 });
      invoiceFindUnique.mockResolvedValueOnce(
        baseInvoice({ status: "draft", sentAt: null, usageCountedAt: null }),
      );

      const { GET } = await import("@/app/api/invoices/public/[token]/route");
      await GET(getReq(), params);

      expect(claimUsage).not.toHaveBeenCalled();
    });

    it("without card payments the owner's payment note is returned for the page", async () => {
      invoiceFindUnique.mockResolvedValueOnce(
        baseInvoice({
          providerProfile: {
            ...baseInvoice().providerProfile,
            offPlatformPaymentNote: "Venmo @tobin",
          },
        }),
      );

      const { GET } = await import("@/app/api/invoices/public/[token]/route");
      const body = await (await GET(getReq(), params)).json();

      expect(body.canPayOnline).toBe(false);
      expect(body.paymentNote).toBe("Venmo @tobin");
    });
  });
});
