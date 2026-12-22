import { beforeEach, describe, expect, it, vi } from "vitest";

const quoteFindFirst = vi.fn();
const invoiceFindFirst = vi.fn();
const serviceFindMany = vi.fn();
const packageFindMany = vi.fn();
const addOnFindMany = vi.fn();
const profileFindUnique = vi.fn();
const loadAttention = vi.fn();
const loadUpcomingAvailability = vi.fn();
const ensureUsageCycleCurrentFor = vi.fn();
const planAccess = vi.fn();

vi.mock("@/records/lib/prisma", () => ({
  prisma: {
    quote: { findFirst: (...a: unknown[]) => quoteFindFirst(...a) },
    invoice: { findFirst: (...a: unknown[]) => invoiceFindFirst(...a) },
    providerService: { findMany: (...a: unknown[]) => serviceFindMany(...a) },
    servicePackage: { findMany: (...a: unknown[]) => packageFindMany(...a) },
    addOn: { findMany: (...a: unknown[]) => addOnFindMany(...a) },
    providerProfile: { findUnique: (...a: unknown[]) => profileFindUnique(...a) },
  },
}));
vi.mock("@/records/lib/attention/load-attention", () => ({
  loadAttention: (...a: unknown[]) => loadAttention(...a),
}));
vi.mock("@/records/lib/availability/upcoming", () => ({
  loadUpcomingAvailability: (...a: unknown[]) => loadUpcomingAvailability(...a),
}));
vi.mock("@/records/lib/usage-cycle", () => ({
  ensureUsageCycleCurrentFor: (...a: unknown[]) => ensureUsageCycleCurrentFor(...a),
}));
vi.mock("@/records/lib/tier/provider-access", () => ({
  getProviderPlanAccess: (...a: unknown[]) => planAccess(...a),
}));
const featureEnabled = vi.fn((_access: unknown, _feature: string) => true);
vi.mock("@/records/lib/tier/features", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/records/lib/tier/features")>()),
  hasProviderPlanFeature: (access: unknown, feature: string) => featureEnabled(access, feature),
}));
vi.mock("@/records/lib/site-url", () => ({ getSiteUrl: () => "https://village.example.com" }));

const ctx = {
  providerProfileId: "profile-a",
  userId: "user-a",
  stytchUserId: "stytch-a",
  scopes: ["village:read"],
  grantId: "grant-a",
  clientId: "client-a",
  timezone: "America/New_York",
};

const PRO = { tier: "PRO", isStudent: false, studentStatusVerified: false };

function payload(result: { content: { text: string }[] }) {
  return JSON.parse(result.content[0]?.text ?? "{}");
}

const QUOTE_ID = "3f0c2f5e-6d6b-4a59-9a3a-1f2e3d4c5b6a";

describe("reads v2 tools", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    planAccess.mockResolvedValue(PRO);
  });

  it("get_quote scopes the lookup to the provider and returns line items", async () => {
    quoteFindFirst.mockResolvedValue({
      id: QUOTE_ID,
      customerId: null,
      customerName: "Sofia Alvarez",
      customerEmail: null,
      customerPhone: null,
      status: "sent",
      subtotalCents: 20000,
      serviceFeeCents: 0,
      totalCents: 20000,
      notes: null,
      declineReason: null,
      token: "tok",
      validUntil: null,
      sentAt: new Date("2026-10-01T12:00:00Z"),
      viewedAt: null,
      respondedAt: null,
      createdAt: new Date("2026-10-01T11:00:00Z"),
      lineItems: [{ id: "li-1", name: "Driveway wash", lineTotalCents: 20000 }],
      invoices: [],
    });
    const { getQuote } = await import("@/records/lib/mcp/tools/get-quote");
    const out = payload(await getQuote(ctx, { quoteId: QUOTE_ID }));
    expect(quoteFindFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: QUOTE_ID, providerProfileId: "profile-a" } }),
    );
    expect(out.quote.publicUrl).toBe("https://village.example.com/quotes/tok?preview=1");
    expect(out.quote.customerLink).toBe("https://village.example.com/quotes/tok");
    expect(out.quote.lineItems).toHaveLength(1);
  });

  it("get_quote returns not found for another provider's quote", async () => {
    quoteFindFirst.mockResolvedValue(null);
    const { getQuote } = await import("@/records/lib/mcp/tools/get-quote");
    const result = await getQuote(ctx, { quoteId: QUOTE_ID });
    expect("isError" in result && result.isError).toBe(true);
  });

  it("get_invoice is gated on the invoices feature", async () => {
    featureEnabled.mockImplementation((_access, feature) => feature !== "invoices");
    const { getInvoice } = await import("@/records/lib/mcp/tools/get-invoice");
    const result = await getInvoice(ctx, { invoiceId: QUOTE_ID });
    expect("isError" in result && result.isError).toBe(true);
    expect(invoiceFindFirst).not.toHaveBeenCalled();
    featureEnabled.mockImplementation(() => true);
  });

  it("list_needs_you keeps dashboard ranking and makes links absolute", async () => {
    loadAttention.mockResolvedValue({
      tasks: [
        {
          id: "a1",
          title: "Reply to Sofia",
          preview: "Can you come Thursday?",
          reason: "Customer asked a question",
          action: "reply",
          source: "comms_task",
          entityKind: "task",
          entityId: "t1",
          amountCents: null,
          createdAt: "2026-10-05T12:00:00.000Z",
          href: "/dashboard/inbox?task=t1",
          vinny: { quickAction: "reply_for_me" },
        },
      ],
      unresolvedCount: 1,
      recommendedItemId: "a1",
      reason: "Sofia is waiting on you.",
      updates: [],
      commsAvailable: true,
    });
    const { listNeedsYou } = await import("@/records/lib/mcp/tools/list-needs-you");
    const out = payload(await listNeedsYou(ctx, {}));
    expect(loadAttention).toHaveBeenCalledWith("profile-a");
    expect(out.items[0]).toMatchObject({
      isRecommended: true,
      vinnyCanHelp: "reply_for_me",
      dashboardUrl: "https://village.example.com/dashboard/inbox?task=t1",
    });
  });

  it("list_services lists only active, non-archived services", async () => {
    serviceFindMany.mockResolvedValue([]);
    packageFindMany.mockResolvedValue([]);
    addOnFindMany.mockResolvedValue([]);
    const { listServices } = await import("@/records/lib/mcp/tools/list-services");
    await listServices(ctx);
    expect(serviceFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { providerProfileId: "profile-a", isActive: true, deletedAt: null },
      }),
    );
  });

  it("get_availability starts on the provider's local date", async () => {
    loadUpcomingAvailability.mockResolvedValue([{ date: "2026-10-06", slots: [] }]);
    const { getAvailability } = await import("@/records/lib/mcp/tools/get-availability");
    const out = payload(await getAvailability(ctx, { startDate: "2026-10-06", days: 1 }));
    expect(loadUpcomingAvailability).toHaveBeenCalledWith({
      providerProfileId: "profile-a",
      start: new Date("2026-10-06T00:00:00.000Z"),
      days: 1,
    });
    expect(out.timezone).toBe("America/New_York");
  });

  it("get_vinny_activity reports usage against the plan allowance", async () => {
    ensureUsageCycleCurrentFor.mockResolvedValue({
      vinnyUsedThisMonth: 7,
      usageCycleStart: new Date("2026-10-01T00:00:00Z"),
    });
    profileFindUnique.mockResolvedValue({ vinnyPackRemaining: 3 });
    loadAttention.mockResolvedValue({
      tasks: [],
      updates: [
        {
          id: "u1",
          title: "Sent Ben a reschedule",
          kind: "reschedule",
          status: "resolved",
          completedAt: "2026-10-05T10:00:00.000Z",
          href: null,
        },
      ],
      commsAvailable: true,
    });
    const { getVinnyActivity } = await import("@/records/lib/mcp/tools/get-vinny-activity");
    const out = payload(await getVinnyActivity(ctx));
    expect(out.usage).toMatchObject({ used: 7, creditsRemaining: 3 });
    expect(out.recent[0].title).toBe("Sent Ben a reschedule");
  });
});
