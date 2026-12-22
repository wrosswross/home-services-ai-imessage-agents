import { describe, it, expect, vi, beforeEach } from "vitest";

const mockFindMany = vi.hoisted(() => vi.fn());

vi.mock("@/lib/prisma", () => ({
  prisma: {
    conversationEvent: { findMany: mockFindMany },
  },
}));

import {
  entityMetadataWhere,
  entityRefFromMetadata,
  eventMatchesEntity,
  listEntityActivity,
} from "@/lib/inbox/entity-activity";

const TENANT = "11111111-1111-4111-8111-111111111111";
const CUSTOMER = "22222222-2222-4222-8222-222222222222";
const CONV = "33333333-3333-4333-8333-333333333333";
const QUOTE = "44444444-4444-4444-8444-444444444444";

beforeEach(() => {
  vi.clearAllMocks();
});

describe("eventMatchesEntity", () => {
  it("matches explicit entityKind/entityId and quoteId aliases", () => {
    expect(
      eventMatchesEntity({ entityKind: "quote", entityId: QUOTE }, "quote", QUOTE),
    ).toBe(true);
    expect(eventMatchesEntity({ quoteId: QUOTE }, "quote", QUOTE)).toBe(true);
    expect(eventMatchesEntity({ bookingId: QUOTE }, "quote", QUOTE)).toBe(false);
  });
});

describe("entityRefFromMetadata", () => {
  it("reads bookingId as a booking entity", () => {
    expect(entityRefFromMetadata({ bookingId: QUOTE })).toEqual({
      entityKind: "booking",
      entityId: QUOTE,
    });
  });
});

describe("listEntityActivity", () => {
  it("requires a customer or entity filter", async () => {
    const result = await listEntityActivity({ tenantId: TENANT });
    expect(result).toEqual({ ok: false, reason: "customer_or_entity_required" });
    expect(mockFindMany).not.toHaveBeenCalled();
  });

  it("returns tenant-scoped customer events newest first", async () => {
    mockFindMany.mockResolvedValueOnce([
      {
        id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        conversationId: CONV,
        customerActorId: CUSTOMER,
        kind: "quote_sent",
        summary: "Quote sent",
        metadata: { entityKind: "quote", entityId: QUOTE },
        createdAt: new Date("2026-08-29T16:00:00.000Z"),
      },
    ]);

    const result = await listEntityActivity({
      tenantId: TENANT,
      customerActorId: CUSTOMER,
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(mockFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { tenantId: TENANT, customerActorId: CUSTOMER },
      }),
    );
    expect(result.items).toEqual([
      {
        id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        conversationId: CONV,
        customerActorId: CUSTOMER,
        kind: "quote_sent",
        summary: "Quote sent",
        entityKind: "quote",
        entityId: QUOTE,
        createdAt: "2026-08-29T16:00:00.000Z",
      },
    ]);
  });

  it("filters by entity kind/id with Postgres JSON path filters", async () => {
    mockFindMany.mockResolvedValueOnce([
      {
        id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        conversationId: CONV,
        customerActorId: CUSTOMER,
        kind: "quote_sent",
        summary: "Quote sent",
        metadata: { quoteId: QUOTE },
        createdAt: new Date("2026-08-29T16:00:00.000Z"),
      },
    ]);

    const result = await listEntityActivity({
      tenantId: TENANT,
      entityKind: "quote",
      entityId: QUOTE,
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(mockFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining(entityMetadataWhere("quote", QUOTE)),
        take: 30,
      }),
    );
    expect(JSON.stringify(mockFindMany.mock.calls[0]?.[0])).not.toContain("200");
    expect(result.items).toHaveLength(1);
    expect(result.items[0]?.entityId).toBe(QUOTE);
  });
});
