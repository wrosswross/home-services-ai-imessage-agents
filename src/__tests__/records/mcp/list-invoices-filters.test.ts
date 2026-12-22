import { beforeEach, describe, expect, it, vi } from "vitest";

const invoiceCount = vi.fn();
const invoiceFindMany = vi.fn();

vi.mock("@/records/lib/prisma", () => ({
  prisma: {
    invoice: {
      count: (...a: unknown[]) => invoiceCount(...a),
      findMany: (...a: unknown[]) => invoiceFindMany(...a),
    },
  },
}));

vi.mock("@/records/lib/tier/provider-access", () => ({
  getProviderPlanAccess: vi.fn(async () => ({
    tier: "GROWTH",
    isStudent: false,
    studentStatusVerified: false,
  })),
}));

vi.mock("@/records/lib/site-url", () => ({
  getSiteUrl: () => "https://village.example.com",
}));

const ctx = {
  providerProfileId: "profile-a",
  userId: "user-a",
  stytchUserId: "stytch-a",
  scopes: ["village:read"],
  grantId: "grant-a",
  clientId: "client-a",
};

describe("list_invoices filters and sort", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    invoiceCount.mockResolvedValue(0);
    invoiceFindMany.mockResolvedValue([]);
  });

  it("applies createdAt where clause for from and to filters", async () => {
    const { listInvoices } = await import("@/records/lib/mcp/tools/list-invoices");
    const from = "2026-07-01T00:00:00.000Z";
    const to = "2026-07-15T23:59:59.000Z";

    await listInvoices(ctx, { from, to, sort: "due_asc" });

    expect(invoiceFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          providerProfileId: "profile-a",
          createdAt: {
            gte: new Date(from),
            lte: new Date(to),
          },
        }),
      }),
    );
  });

  it("applies dueAt where clause with not null for dueFrom and dueTo", async () => {
    const { listInvoices } = await import("@/records/lib/mcp/tools/list-invoices");
    const dueFrom = "2026-07-01T00:00:00.000Z";
    const dueTo = "2026-07-31T23:59:59.000Z";

    await listInvoices(ctx, { dueFrom, dueTo, sort: "due_asc" });

    expect(invoiceFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          dueAt: {
            gte: new Date(dueFrom),
            lte: new Date(dueTo),
            not: null,
          },
        }),
      }),
    );
  });

  it("rejects when to is before from", async () => {
    const { listInvoices } = await import("@/records/lib/mcp/tools/list-invoices");
    const result = await listInvoices(ctx, {
      from: "2026-07-15T00:00:00.000Z",
      to: "2026-07-01T00:00:00.000Z",
    });
    const text = result.content[0]?.text ?? "";
    expect(text).toContain("`to` must be after `from`");
    expect(invoiceFindMany).not.toHaveBeenCalled();
  });

  it("defaults to actionable orderBy including dueAt asc", async () => {
    const { listInvoices } = await import("@/records/lib/mcp/tools/list-invoices");
    await listInvoices(ctx, {});

    expect(invoiceFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        orderBy: [{ dueAt: "asc" }, { createdAt: "desc" }],
      }),
    );
  });

  it("uses createdAt desc when sort is created_desc", async () => {
    const { listInvoices } = await import("@/records/lib/mcp/tools/list-invoices");
    await listInvoices(ctx, { sort: "created_desc" });

    expect(invoiceFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        orderBy: { createdAt: "desc" },
      }),
    );
  });

  it("marks viewed invoice with past dueAt as isOverdue true", async () => {
    const pastDue = new Date("2026-06-01T00:00:00.000Z");
    invoiceCount.mockResolvedValue(1);
    invoiceFindMany.mockResolvedValue([
      {
        id: "inv-1",
        invoiceNumber: "INV-1",
        customerName: "Pat",
        status: "viewed",
        totalCents: 12000,
        token: "tok-abc",
        dueAt: pastDue,
        paidAt: null,
        sentAt: new Date("2026-05-01T00:00:00.000Z"),
        createdAt: new Date("2026-05-01T00:00:00.000Z"),
      },
    ]);

    const { listInvoices } = await import("@/records/lib/mcp/tools/list-invoices");
    const result = await listInvoices(ctx, {});
    const payload = JSON.parse(result.content[0]?.text ?? "") as {
      invoices: Array<{ isOverdue: boolean; status: string }>;
    };

    expect(payload.invoices[0]?.status).toBe("viewed");
    expect(payload.invoices[0]?.isOverdue).toBe(true);
  });

  it("marks overdue status as isOverdue true even without dueAt", async () => {
    invoiceCount.mockResolvedValue(1);
    invoiceFindMany.mockResolvedValue([
      {
        id: "inv-2",
        invoiceNumber: "INV-2",
        customerName: "Sam",
        status: "overdue",
        totalCents: 5000,
        token: "tok-def",
        dueAt: null,
        paidAt: null,
        sentAt: new Date("2026-05-01T00:00:00.000Z"),
        createdAt: new Date("2026-05-01T00:00:00.000Z"),
      },
    ]);

    const { listInvoices } = await import("@/records/lib/mcp/tools/list-invoices");
    const result = await listInvoices(ctx, {});
    const payload = JSON.parse(result.content[0]?.text ?? "") as {
      invoices: Array<{ isOverdue: boolean }>;
    };

    expect(payload.invoices[0]?.isOverdue).toBe(true);
  });

  it("status overdue also matches sent or viewed invoices past their due date", async () => {
    const { listInvoices } = await import("@/records/lib/mcp/tools/list-invoices");
    await listInvoices(ctx, { status: "overdue" });

    const where = invoiceFindMany.mock.calls[0]?.[0]?.where;
    expect(where).toMatchObject({
      providerProfileId: "profile-a",
      OR: [
        { status: "overdue" },
        { status: { in: ["sent", "viewed"] }, dueAt: { lt: expect.any(Date) } },
      ],
    });
  });

  it("actionable lists unpaid invoices before paid ones and pages across both", async () => {
    const row = (id: string, status: string) => ({
      id,
      invoiceNumber: id,
      customerName: "Pat",
      status,
      totalCents: 100,
      token: id,
      dueAt: null,
      paidAt: null,
      sentAt: null,
      createdAt: new Date("2026-05-01T00:00:00.000Z"),
    });
    // 2 open, 3 closed; page size 3.
    invoiceCount.mockImplementation(async ({ where }) =>
      JSON.stringify(where).includes('"paid"') ? 3 : 2,
    );
    invoiceFindMany.mockImplementation(async ({ where, skip, take }) => {
      const open = [row("open-1", "sent"), row("open-2", "overdue")];
      const closed = [row("paid-1", "paid"), row("paid-2", "paid"), row("void-1", "cancelled")];
      const pool = JSON.stringify(where).includes('"paid"') ? closed : open;
      return pool.slice(skip, skip + take);
    });

    const { listInvoices } = await import("@/records/lib/mcp/tools/list-invoices");
    const first = JSON.parse((await listInvoices(ctx, { limit: 3 })).content[0]?.text ?? "") as {
      invoices: Array<{ id: string }>;
      total: number;
      nextCursor: string | null;
    };
    expect(first.invoices.map((i) => i.id)).toEqual(["open-1", "open-2", "paid-1"]);
    expect(first.total).toBe(5);

    const second = JSON.parse(
      (await listInvoices(ctx, { limit: 3, cursor: first.nextCursor ?? undefined })).content[0]
        ?.text ?? "",
    ) as { invoices: Array<{ id: string }>; nextCursor: string | null };
    expect(second.invoices.map((i) => i.id)).toEqual(["paid-2", "void-1"]);
    expect(second.nextCursor).toBeNull();
  });
});
