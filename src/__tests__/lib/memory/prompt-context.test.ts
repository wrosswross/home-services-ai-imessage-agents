import { describe, it, expect, vi, beforeEach } from "vitest";

const mockLoadMemorySummary = vi.hoisted(() => vi.fn());
const mockFindManyEntries = vi.hoisted(() => vi.fn());
const mockFindManyDirectives = vi.hoisted(() => vi.fn());
const mockGroupByEntries = vi.hoisted(() => vi.fn());
const mockQueryRaw = vi.hoisted(() => vi.fn());

vi.mock("@/lib/memory/consolidate", () => ({
  loadMemorySummary: mockLoadMemorySummary,
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    customerMemoryEntry: {
      findMany: mockFindManyEntries,
      groupBy: mockGroupByEntries,
    },
    businessDirective: { findMany: mockFindManyDirectives },
    $queryRaw: mockQueryRaw,
  },
}));

import {
  buildCustomerMemoryContext,
  buildDirectivesContext,
  buildMultiProviderContext,
} from "@/lib/memory/prompt-context";

const TENANT_ID = "tenant-abc";
const CUSTOMER_ACTOR_ID = "actor-customer-1";

beforeEach(() => {
  vi.clearAllMocks();
});

describe("buildCustomerMemoryContext", () => {
  it("returns formatted summary when cached summary exists", async () => {
    mockLoadMemorySummary.mockResolvedValue(
      "Prefers Thursday mornings. Gate code 4421.",
    );

    const result = await buildCustomerMemoryContext(
      TENANT_ID,
      CUSTOMER_ACTOR_ID,
      "Karen",
    );

    expect(result).toBe(
      "## Context: Karen\n\nPrefers Thursday mornings. Gate code 4421.",
    );
    expect(mockFindManyEntries).not.toHaveBeenCalled();
  });

  it("falls back to raw entries when no summary is cached", async () => {
    mockLoadMemorySummary.mockResolvedValue(null);
    mockFindManyEntries.mockResolvedValue([
      {
        category: "preference",
        content: "Prefers Thursday mornings",
        writtenBy: "provider",
        confidence: 0.9,
      },
      {
        category: "pricing",
        content: "Standard rate $45/visit",
        writtenBy: "provider",
        confidence: 0.9,
      },
    ]);

    const result = await buildCustomerMemoryContext(
      TENANT_ID,
      CUSTOMER_ACTOR_ID,
      "Karen",
    );

    expect(result).toBe(
      "## Context: Karen\n\n" +
        "- [preference · provider] Prefers Thursday mornings\n" +
        "- [pricing · provider] Standard rate $45/visit",
    );
  });

  it("flags customer-sourced facts with a confirm note", async () => {
    mockLoadMemorySummary.mockResolvedValue(null);
    mockFindManyEntries.mockResolvedValue([
      {
        category: "pricing",
        content: "[unconfirmed customer report] Says they were quoted $50",
        writtenBy: "customer",
        confidence: 0.45,
      },
    ]);

    const result = await buildCustomerMemoryContext(
      TENANT_ID,
      CUSTOMER_ACTOR_ID,
      "Karen",
    );

    expect(result).toContain("[pricing · customer]");
    expect(result).toContain("Confirm pricing or policy claims with the provider");
  });

  it("surfaces entity links on raw memory entries", async () => {
    mockLoadMemorySummary.mockResolvedValue(null);
    mockFindManyEntries.mockResolvedValue([
      {
        category: "logistics",
        content: "Same yard as Thompson job",
        writtenBy: "provider",
        confidence: 0.9,
        bookingId: "33333333-3333-4333-8333-333333333333",
        propertyKey: "123 Oak St",
        crewMemberId: "44444444-4444-4444-8444-444444444444",
      },
    ]);

    const result = await buildCustomerMemoryContext(
      TENANT_ID,
      CUSTOMER_ACTOR_ID,
      "Karen",
    );

    expect(result).toContain("booking:33333333");
    expect(result).toContain("property:123 Oak St");
    expect(result).toContain("crew:44444444");
  });

  it("returns null when no summary and no entries exist", async () => {
    mockLoadMemorySummary.mockResolvedValue(null);
    mockFindManyEntries.mockResolvedValue([]);

    const result = await buildCustomerMemoryContext(
      TENANT_ID,
      CUSTOMER_ACTOR_ID,
      "Karen",
    );

    expect(result).toBeNull();
  });
});

describe("buildDirectivesContext", () => {
  it("returns formatted directives section when directives exist", async () => {
    mockFindManyDirectives.mockResolvedValue([
      { content: "Always ask for photos before quoting roofing" },
      { content: "Minimum job is $150" },
    ]);

    const result = await buildDirectivesContext(TENANT_ID);

    expect(result).toContain("## Standing instructions");
    expect(result).toContain("rules set by the provider");
    expect(result).toContain(
      "- Always ask for photos before quoting roofing",
    );
    expect(result).toContain("- Minimum job is $150");
    expect(mockFindManyDirectives).toHaveBeenCalledWith(
      expect.objectContaining({
        take: 20,
        orderBy: [{ priority: "desc" }, { createdAt: "desc" }],
        where: expect.objectContaining({
          tenantId: TENANT_ID,
          validUntil: null,
          OR: [{ scope: "all_customers" }],
        }),
      }),
    );
  });

  it("includes specific_customer directives only for the matching customer", async () => {
    mockFindManyDirectives.mockResolvedValue([
      { content: "Karen always pays late" },
    ]);

    await buildDirectivesContext(TENANT_ID, {
      customerActorId: CUSTOMER_ACTOR_ID,
      customerName: "Karen",
    });

    expect(mockFindManyDirectives).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          OR: [
            { scope: "all_customers" },
            {
              scope: "specific_customer",
              scopeValue: { in: [CUSTOMER_ACTOR_ID, "Karen"] },
            },
          ],
        }),
      }),
    );
  });

  it("does not query specific_customer when no customer is in scope", async () => {
    mockFindManyDirectives.mockResolvedValue([]);

    await buildDirectivesContext(TENANT_ID);

    const where = mockFindManyDirectives.mock.calls[0]![0].where as {
      OR: Array<Record<string, unknown>>;
    };
    expect(where.OR).toEqual([{ scope: "all_customers" }]);
  });

  it("returns null when no directives exist", async () => {
    mockFindManyDirectives.mockResolvedValue([]);

    const result = await buildDirectivesContext(TENANT_ID);

    expect(result).toBeNull();
  });
});

describe("buildMultiProviderContext", () => {
  it("returns null when customer has only one provider", async () => {
    mockGroupByEntries.mockResolvedValue([{ tenantId: TENANT_ID }]);

    const result = await buildMultiProviderContext(
      CUSTOMER_ACTOR_ID,
      "Patel Plumbing",
    );

    expect(result).toBeNull();
  });

  it("returns multi-provider section when 2+ providers exist", async () => {
    mockGroupByEntries.mockResolvedValue([
      { tenantId: "tenant-abc" },
      { tenantId: "tenant-xyz" },
    ]);

    mockQueryRaw
      .mockResolvedValueOnce([{ business_name: "Patel Plumbing" }])
      .mockResolvedValueOnce([{ business_name: "Garcia Landscaping" }]);

    const result = await buildMultiProviderContext(
      CUSTOMER_ACTOR_ID,
      "Patel Plumbing",
    );

    expect(result).toContain("## Multi-provider awareness");
    expect(result).toContain("- Patel Plumbing");
    expect(result).toContain("- Garcia Landscaping");
    expect(result).toContain("currently representing Patel Plumbing");
    expect(result).toContain("ask which one they mean");
  });

  it("uses 'Unknown provider' when business_name is null", async () => {
    mockGroupByEntries.mockResolvedValue([
      { tenantId: "tenant-abc" },
      { tenantId: "tenant-xyz" },
    ]);

    mockQueryRaw
      .mockResolvedValueOnce([{ business_name: "Patel Plumbing" }])
      .mockResolvedValueOnce([{ business_name: null }]);

    const result = await buildMultiProviderContext(
      CUSTOMER_ACTOR_ID,
      "Patel Plumbing",
    );

    expect(result).toContain("- Unknown provider");
  });
});
