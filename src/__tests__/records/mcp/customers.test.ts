import { beforeEach, describe, expect, it, vi } from "vitest";

const customerFindMany = vi.fn();
const customerFindFirst = vi.fn();
const bookingFindMany = vi.fn();
const bookingCount = vi.fn();
const invoiceGroupBy = vi.fn();
const invoiceCount = vi.fn();
const invoiceAggregate = vi.fn();
const quoteCount = vi.fn();

vi.mock("@/records/lib/prisma", () => ({
  prisma: {
    customer: {
      findMany: (...a: unknown[]) => customerFindMany(...a),
      findFirst: (...a: unknown[]) => customerFindFirst(...a),
    },
    booking: {
      findMany: (...a: unknown[]) => bookingFindMany(...a),
      count: (...a: unknown[]) => bookingCount(...a),
    },
    invoice: {
      groupBy: (...a: unknown[]) => invoiceGroupBy(...a),
      count: (...a: unknown[]) => invoiceCount(...a),
      aggregate: (...a: unknown[]) => invoiceAggregate(...a),
    },
    quote: {
      count: (...a: unknown[]) => quoteCount(...a),
    },
  },
}));

const ctxA = {
  providerProfileId: "profile-a",
  userId: "user-a",
  stytchUserId: "stytch-a",
  scopes: ["village:read"],
  grantId: "grant-a",
  clientId: "client-a",
};

const ctxB = {
  ...ctxA,
  providerProfileId: "profile-b",
  userId: "user-b",
  grantId: "grant-b",
};

function parsePayload(result: { content: { text: string }[]; isError?: boolean }) {
  return JSON.parse(result.content[0]?.text ?? "{}") as Record<string, unknown>;
}

describe("MCP list_customers / get_customer", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    invoiceGroupBy.mockResolvedValue([]);
    bookingFindMany.mockResolvedValue([]);
    bookingCount.mockResolvedValue(0);
    invoiceCount.mockResolvedValue(0);
    invoiceAggregate.mockResolvedValue({ _sum: { totalCents: 0 } });
    quoteCount.mockResolvedValue(0);
  });

  it("list_customers scopes queries to the authenticated provider", async () => {
    customerFindMany.mockResolvedValue([
      {
        id: "cust-1",
        name: "Pat Lee",
        email: "pat@example.com",
        phone: "5551234567",
        city: "Austin",
        state: "TX",
        zip: "78701",
      },
    ]);
    bookingFindMany.mockResolvedValue([
      {
        scheduledAt: new Date("2026-06-01T12:00:00.000Z"),
        quote: { customerId: "cust-1" },
      },
    ]);
    invoiceGroupBy.mockResolvedValue([{ customerId: "cust-1", _sum: { totalCents: 15000 } }]);

    const { listCustomers } = await import("@/records/lib/mcp/tools/list-customers");
    const result = await listCustomers(ctxA, {});
    const payload = parsePayload(result) as {
      customers: Array<{
        id: string;
        jobsCount: number;
        lastJobAt: string | null;
        totalCents: number;
      }>;
    };

    expect(customerFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ providerProfileId: "profile-a" }),
      }),
    );
    expect(bookingFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ providerProfileId: "profile-a" }),
      }),
    );
    expect(payload.customers[0]?.jobsCount).toBe(1);
    expect(payload.customers[0]?.lastJobAt).toBe("2026-06-01T12:00:00.000Z");
    expect(payload.customers[0]?.totalCents).toBe(15000);

    await listCustomers(ctxB, {});
    expect(customerFindMany).toHaveBeenLastCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ providerProfileId: "profile-b" }),
      }),
    );
  });

  it("list_customers lapseDays keeps never-booked and lapsed customers only", async () => {
    const recent = new Date();
    const old = new Date(Date.now() - 90 * 24 * 60 * 60 * 1000);

    customerFindMany.mockResolvedValue([
      {
        id: "cust-recent",
        name: "Recent",
        email: null,
        phone: null,
        city: null,
        state: null,
        zip: null,
      },
      {
        id: "cust-old",
        name: "Old",
        email: null,
        phone: null,
        city: null,
        state: null,
        zip: null,
      },
      {
        id: "cust-never",
        name: "Never",
        email: null,
        phone: null,
        city: null,
        state: null,
        zip: null,
      },
    ]);
    bookingFindMany.mockResolvedValue([
      {
        scheduledAt: recent,
        quote: { customerId: "cust-recent" },
      },
      {
        scheduledAt: old,
        quote: { customerId: "cust-old" },
      },
    ]);

    const { listCustomers } = await import("@/records/lib/mcp/tools/list-customers");
    const result = await listCustomers(ctxA, { lapseDays: 30 });
    const payload = parsePayload(result) as {
      customers: Array<{ id: string; lastJobAt: string | null }>;
      total: number;
    };

    const ids = payload.customers.map((c) => c.id);
    expect(ids).toContain("cust-old");
    expect(ids).toContain("cust-never");
    expect(ids).not.toContain("cust-recent");
    expect(payload.total).toBe(2);
  });

  it("list_customers counts jobs linked straight to the customer, not only through a quote", async () => {
    customerFindMany.mockResolvedValue([
      {
        id: "cust-direct",
        name: "Direct",
        email: null,
        phone: null,
        city: null,
        state: null,
        zip: null,
      },
    ]);
    bookingFindMany.mockResolvedValue([
      { scheduledAt: new Date(), customerId: "cust-direct", quote: null },
    ]);

    const { listCustomers } = await import("@/records/lib/mcp/tools/list-customers");
    const payload = parsePayload(await listCustomers(ctxA, { lapseDays: 30 })) as { total: number };

    expect(payload.total).toBe(0);
    expect(bookingFindMany).toHaveBeenLastCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          providerProfileId: "profile-a",
          OR: [
            { customerId: { in: ["cust-direct"] } },
            { quote: { customerId: { in: ["cust-direct"] } } },
          ],
        }),
      }),
    );
  });

  it("list_customers bookedBefore drops people who never hired the business, and counts real jobs only", async () => {
    customerFindMany.mockResolvedValue([
      { id: "cust-old", name: "Old", email: null, phone: null, city: null, state: null, zip: null },
      {
        id: "cust-never",
        name: "Never",
        email: null,
        phone: null,
        city: null,
        state: null,
        zip: null,
      },
    ]);
    bookingFindMany.mockResolvedValue([
      {
        scheduledAt: new Date(Date.now() - 200 * 24 * 60 * 60 * 1000),
        customerId: "cust-old",
        quote: null,
      },
    ]);

    const { listCustomers } = await import("@/records/lib/mcp/tools/list-customers");
    const payload = parsePayload(
      await listCustomers(ctxA, { lapseDays: 90, bookedBefore: true }),
    ) as { customers: Array<{ id: string }>; summary: string };

    expect(payload.customers.map((c) => c.id)).toEqual(["cust-old"]);
    expect(payload.summary).toContain("booked before");
    expect(bookingFindMany).toHaveBeenLastCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          status: {
            in: ["accepted", "escrow_funded", "in_progress", "completed", "confirmed", "paid_out"],
          },
        }),
      }),
    );
  });

  it("get_customer rejects another provider's customer id", async () => {
    customerFindFirst.mockResolvedValue(null);

    const { getCustomer } = await import("@/records/lib/mcp/tools/get-customer");
    const result = await getCustomer(ctxA, {
      customerId: "11111111-1111-4111-8111-111111111111",
    });

    expect(result.isError).toBe(true);
    expect(customerFindFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          id: "11111111-1111-4111-8111-111111111111",
          providerProfileId: "profile-a",
        },
      }),
    );
    const payload = parsePayload(result);
    expect(payload.summary).toMatch(/not found/i);
  });

  it("get_customer returns recent jobs scoped to the provider", async () => {
    customerFindFirst.mockResolvedValue({
      id: "cust-1",
      name: "Pat Lee",
      email: "pat@example.com",
      phone: "5551234567",
      addressLine1: "1 Main St",
      city: "Austin",
      state: "TX",
      zip: "78701",
      notes: null,
    });
    bookingFindMany.mockResolvedValue([
      {
        id: "job-1",
        status: "completed",
        scheduledAt: new Date("2026-07-01T15:00:00.000Z"),
        addressLine1: "1 Main St",
        city: "Austin",
        state: "TX",
        zip: "78701",
        serviceOffering: {
          serviceCategory: { name: "Pressure washing" },
        },
      },
    ]);
    bookingCount.mockResolvedValue(1);
    quoteCount.mockResolvedValue(2);
    invoiceCount.mockResolvedValue(1);
    invoiceAggregate.mockResolvedValue({ _sum: { totalCents: 25000 } });

    const { getCustomer } = await import("@/records/lib/mcp/tools/get-customer");
    const result = await getCustomer(ctxA, {
      customerId: "11111111-1111-4111-8111-111111111111",
    });
    const payload = parsePayload(result) as {
      customer: {
        name: string;
        totalCents: number;
        openQuotesCount: number;
        openInvoicesCount: number;
      };
      recentJobs: Array<{ id: string; service: string; address: string }>;
    };

    expect(result.isError).toBeUndefined();
    expect(payload.customer.name).toBe("Pat Lee");
    expect(payload.customer.totalCents).toBe(25000);
    expect(payload.customer.openQuotesCount).toBe(2);
    expect(payload.customer.openInvoicesCount).toBe(1);
    expect(payload.recentJobs[0]?.id).toBe("job-1");
    expect(payload.recentJobs[0]?.service).toBe("Pressure washing");
    expect(payload.recentJobs[0]?.address).toContain("Austin");
    expect(bookingFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ providerProfileId: "profile-a" }),
      }),
    );
  });
});
