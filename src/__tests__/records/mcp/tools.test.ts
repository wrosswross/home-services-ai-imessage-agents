import { beforeEach, describe, expect, it, vi } from "vitest";

const bookingCount = vi.fn();
const bookingFindMany = vi.fn();
const invoiceCount = vi.fn();
const invoiceFindMany = vi.fn();
const invoiceAggregate = vi.fn();
const quoteCount = vi.fn();
const profileFindUnique = vi.fn();

vi.mock("@/records/lib/prisma", () => ({
  prisma: {
    booking: {
      count: (...a: unknown[]) => bookingCount(...a),
      findMany: (...a: unknown[]) => bookingFindMany(...a),
    },
    invoice: {
      count: (...a: unknown[]) => invoiceCount(...a),
      findMany: (...a: unknown[]) => invoiceFindMany(...a),
      aggregate: (...a: unknown[]) => invoiceAggregate(...a),
    },
    quote: { count: (...a: unknown[]) => quoteCount(...a) },
    providerProfile: {
      findUnique: (...a: unknown[]) => profileFindUnique(...a),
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

describe("MCP tools happy paths + scoping", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("get_business_snapshot returns summary for the provider", async () => {
    profileFindUnique.mockResolvedValue({
      id: "profile-a",
      businessName: "Ace Wash",
      slug: "ace-wash",
      storefrontEnabled: true,
      tier: "GROWTH",
      userId: "user-a",
      user: {
        firstName: "Ace",
        lastName: "Wash",
        isStudent: false,
        studentStatusVerified: false,
      },
    });
    bookingCount.mockResolvedValue(3);
    invoiceAggregate.mockResolvedValue({
      _sum: { totalCents: 45000 },
      _count: { _all: 2 },
    });
    quoteCount.mockResolvedValue(1);

    const { getBusinessSnapshot } = await import("@/records/lib/mcp/tools/business-snapshot");
    const result = await getBusinessSnapshot(ctxA);
    const text = result.content[0]?.text ?? "";
    const payload = JSON.parse(text) as {
      summary: string;
      thisWeekJobCount: number;
      outstandingInvoiceTotalCents: number;
    };
    expect(payload.summary).toContain("Ace Wash");
    expect(payload.thisWeekJobCount).toBe(3);
    expect(payload.outstandingInvoiceTotalCents).toBe(45000);
  });

  it("list_jobs only queries the authenticated provider profile", async () => {
    bookingCount.mockResolvedValue(1);
    bookingFindMany.mockResolvedValue([
      {
        id: "job-1",
        status: "confirmed",
        scheduledAt: new Date("2026-07-16T15:00:00.000Z"),
        customerName: "Pat",
        addressLine1: "1 Main",
        city: "Austin",
        state: "TX",
        zip: "78701",
        customerProfile: null,
        serviceOffering: {
          serviceCategory: { name: "Pressure washing" },
        },
        conversation: null,
      },
    ]);

    const { listJobs } = await import("@/records/lib/mcp/tools/list-jobs");
    await listJobs(ctxA, {});
    expect(bookingFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ providerProfileId: "profile-a" }),
      }),
    );

    await listJobs(ctxB, {});
    expect(bookingFindMany).toHaveBeenLastCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ providerProfileId: "profile-b" }),
      }),
    );
  });

  it("list_jobs returns provider-local times and queries in the wall-clock frame", async () => {
    // 08:30Z is stored wall-clock for 8:30am in New York (see src/lib/calendar/wall-clock.ts).
    bookingCount.mockResolvedValue(1);
    bookingFindMany.mockResolvedValue([
      {
        id: "job-ny",
        status: "accepted",
        scheduledAt: new Date("2026-10-05T08:30:00.000Z"),
        customerName: "Sofia Alvarez",
        addressLine1: "18 Berry St",
        city: "Brooklyn",
        state: "NY",
        zip: "11249",
        customerProfile: null,
        serviceOffering: { serviceCategory: { name: "Pressure washing" } },
        conversation: null,
      },
    ]);

    const { listJobs } = await import("@/records/lib/mcp/tools/list-jobs");
    const result = await listJobs(
      { ...ctxA, timezone: "America/New_York" },
      { from: "2026-10-05T04:00:00.000Z", to: "2026-10-06T04:00:00.000Z" },
    );

    expect(bookingFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          scheduledAt: {
            gte: new Date("2026-10-05T00:00:00.000Z"),
            lte: new Date("2026-10-06T00:00:00.000Z"),
          },
        }),
      }),
    );

    const payload = JSON.parse(result.content[0]?.text ?? "{}");
    expect(payload.timezone).toBe("America/New_York");
    expect(payload.jobs[0].scheduledAt).toBe("2026-10-05T12:30:00.000Z");
    expect(payload.jobs[0].scheduledAtLocal).toBe("Mon, Oct 5 at 8:30am ET");
  });

  it("list_invoices includes public viewer URL and scopes to provider", async () => {
    invoiceCount.mockResolvedValue(1);
    invoiceFindMany.mockResolvedValue([
      {
        id: "inv-1",
        invoiceNumber: "INV-1",
        customerName: "Pat",
        status: "sent",
        totalCents: 12000,
        token: "tok-abc",
        dueAt: null,
        paidAt: null,
        sentAt: new Date(),
        createdAt: new Date(),
      },
    ]);

    const { listInvoices } = await import("@/records/lib/mcp/tools/list-invoices");
    const result = await listInvoices(ctxA, {});
    const payload = JSON.parse(result.content[0]?.text ?? "") as {
      invoices: Array<{ publicUrl: string; customerLink: string }>;
    };
    // The owner's link is a preview; customerLink is the one to forward.
    expect(payload.invoices[0]?.publicUrl).toBe("https://village.example.com/invoices/tok-abc?preview=1");
    expect(payload.invoices[0]?.customerLink).toBe("https://village.example.com/invoices/tok-abc");
    expect(invoiceFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ providerProfileId: "profile-a" }),
      }),
    );
  });
});
