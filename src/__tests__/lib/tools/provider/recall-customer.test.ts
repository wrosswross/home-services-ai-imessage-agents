import { describe, it, expect, vi, beforeEach } from "vitest";

const mockLookupCustomer = vi.hoisted(() => vi.fn());
const mockLoadMemorySummary = vi.hoisted(() => vi.fn());
const mockActorFindFirst = vi.hoisted(() => vi.fn());
const mockMemoryEntryFindMany = vi.hoisted(() => vi.fn());
const mockConversationEventFindMany = vi.hoisted(() => vi.fn());

vi.mock("@/lib/context", () => ({
  requireCtx: vi.fn(() => ({
    conversationId: "conv-1",
    tenantId: "tenant-1",
    mode: "provider_dm",
    channel: "sms",
    actorId: "provider-actor-1",
    role: "provider",
    participants: [],
    scopedToProviderProfileId: null,
  })),
  ctxStore: { run: vi.fn((_ctx: unknown, fn: () => unknown) => fn()) },
}));

vi.mock("@/lib/provider/provider-data", () => ({
  lookupCustomer: mockLookupCustomer,
}));

vi.mock("@/lib/memory/consolidate", () => ({
  loadMemorySummary: mockLoadMemorySummary,
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    actor: { findFirst: mockActorFindFirst },
    customerMemoryEntry: { findMany: mockMemoryEntryFindMany },
    conversationEvent: { findMany: mockConversationEventFindMany },
  },
}));

import { recallCustomer } from "@/lib/tools/provider/recall-customer";

const handler = (
  recallCustomer as { handler: (i: unknown, o: unknown) => Promise<string> }
).handler;

const SINGLE_CUSTOMER = {
  customerProfileId: "cp-1",
  crmCustomerId: null,
  userId: "u-1",
  firstName: "Karen",
  lastName: "Smith",
  phone: "+14045551234",
  email: "karen@example.com",
  addressLine1: null,
  city: "Atlanta",
  state: "GA",
  zip: null,
  bookingsWithThisProvider: 5,
  lastBookingAt: new Date("2026-05-01"),
  lastInvoiceStatus: "paid",
  clientNote: null,
  source: "booking" as const,
};

const CRM_ONLY = {
  customerProfileId: null,
  crmCustomerId: "crm-miles",
  userId: null,
  firstName: "Miles",
  lastName: "Hollis",
  phone: "+14045550100",
  email: "miles@example.com",
  addressLine1: "123 Main St",
  city: "Atlanta",
  state: "GA",
  zip: "30301",
  bookingsWithThisProvider: 0,
  lastBookingAt: null,
  lastInvoiceStatus: null,
  clientNote: "Gate code 4421. Dog in backyard.",
  source: "crm" as const,
};

const ACTOR = {
  id: "actor-customer-1",
  phoneE164: "+14045551234",
  email: "karen@example.com",
};

beforeEach(() => {
  vi.clearAllMocks();
  mockLookupCustomer.mockResolvedValue([]);
  mockLoadMemorySummary.mockResolvedValue(null);
  mockActorFindFirst.mockResolvedValue(null);
  mockMemoryEntryFindMany.mockResolvedValue([]);
  mockConversationEventFindMany.mockResolvedValue([]);
});

describe("recall_customer", () => {
  it("returns formatted output with memory summary", async () => {
    mockLookupCustomer.mockResolvedValueOnce([SINGLE_CUSTOMER]);
    mockActorFindFirst.mockResolvedValueOnce(ACTOR);
    mockLoadMemorySummary.mockResolvedValueOnce(
      "Karen prefers Thursday mornings. Discount: 15%.",
    );

    const result = await handler({ customerIdentifier: "Karen" }, null);

    expect(result).toContain("Customer: Karen Smith");
    expect(result).toContain("Phone: +14045551234");
    expect(result).toContain("Email: karen@example.com");
    expect(result).toContain("Karen prefers Thursday mornings. Discount: 15%.");
    expect(result).toContain("Recent activity:");
  });

  it("falls back to raw entries when no summary exists", async () => {
    mockLookupCustomer.mockResolvedValueOnce([SINGLE_CUSTOMER]);
    mockActorFindFirst.mockResolvedValueOnce(ACTOR);
    mockLoadMemorySummary.mockResolvedValueOnce(null);
    mockMemoryEntryFindMany.mockResolvedValueOnce([
      { category: "preference", content: "Prefers text over calls", createdAt: new Date("2026-05-10") },
      { category: "pricing", content: "Quoted $200 for lawn care", createdAt: new Date("2026-05-08") },
    ]);

    const result = await handler({ customerIdentifier: "Karen" }, null);

    expect(result).toContain("- [preference] Prefers text over calls");
    expect(result).toContain("- [pricing] Quoted $200 for lawn care");
  });

  it("shows 'no stored memory' when nothing exists", async () => {
    mockLookupCustomer.mockResolvedValueOnce([SINGLE_CUSTOMER]);
    mockActorFindFirst.mockResolvedValueOnce(ACTOR);
    mockLoadMemorySummary.mockResolvedValueOnce(null);
    mockMemoryEntryFindMany.mockResolvedValueOnce([]);

    const result = await handler({ customerIdentifier: "Karen" }, null);

    expect(result).toContain("No stored memory for this customer yet.");
  });

  it("includes recent events with dates and summaries", async () => {
    mockLookupCustomer.mockResolvedValueOnce([SINGLE_CUSTOMER]);
    mockActorFindFirst.mockResolvedValueOnce(ACTOR);
    mockConversationEventFindMany.mockResolvedValueOnce([
      {
        kind: "booking_confirmed",
        summary: "Lawn mowing confirmed for May 20",
        createdAt: new Date("2026-05-18"),
      },
      {
        kind: "invoice_paid",
        summary: "Invoice #42 paid ($150)",
        createdAt: new Date("2026-05-15"),
      },
    ]);

    const result = await handler({ customerIdentifier: "Karen" }, null);

    expect(result).toContain("- 2026-05-18: Lawn mowing confirmed for May 20");
    expect(result).toContain("- 2026-05-15: Invoice #42 paid ($150)");
  });

  it("returns not-found message when customer doesn't exist", async () => {
    mockLookupCustomer.mockResolvedValueOnce([]);

    const result = await handler({ customerIdentifier: "Nobody" }, null);

    expect(result).toBe('No customer found matching "Nobody".');
  });

  it("returns numbered list for multiple matches", async () => {
    mockLookupCustomer.mockResolvedValueOnce([
      { ...SINGLE_CUSTOMER, firstName: "Karen", lastName: "Smith" },
      { ...SINGLE_CUSTOMER, customerProfileId: "cp-2", userId: "u-2", firstName: "Karl", lastName: "Stevens" },
    ]);

    const result = await handler({ customerIdentifier: "Ka" }, null);

    expect(result).toContain("Found 2 matches");
    expect(result).toMatch(/1\. Karen Smith/);
    expect(result).toMatch(/2\. Karl Stevens/);
  });

  it("prompts for identifier when missing", async () => {
    const result = await handler({ customerIdentifier: "" }, null);

    expect(result).toBe("Which customer? Give me a name, phone, or email.");
  });

  it("CRM-only: returns contact fields and CRM notes without requiring a User/actor", async () => {
    mockLookupCustomer.mockResolvedValueOnce([CRM_ONLY]);

    const result = await handler({ customerIdentifier: "Miles" }, null);

    expect(result).toContain("Customer: Miles Hollis");
    expect(result).toContain("Phone: +14045550100");
    expect(result).toContain("Email: miles@example.com");
    expect(result).toContain("123 Main St");
    expect(result).toContain("Gate code 4421. Dog in backyard.");
    expect(result).not.toMatch(/no linked user profile/i);
    expect(mockActorFindFirst).not.toHaveBeenCalled();
    expect(mockLoadMemorySummary).not.toHaveBeenCalled();
  });

  it("User-linked path still loads memory when actor exists", async () => {
    mockLookupCustomer.mockResolvedValueOnce([SINGLE_CUSTOMER]);
    mockActorFindFirst.mockResolvedValueOnce(ACTOR);
    mockLoadMemorySummary.mockResolvedValueOnce("Prefers Thursday mornings.");

    const result = await handler({ customerIdentifier: "Karen" }, null);

    expect(result).toContain("Prefers Thursday mornings.");
    expect(mockActorFindFirst).toHaveBeenCalled();
  });
});
