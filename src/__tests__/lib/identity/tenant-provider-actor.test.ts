import { beforeEach, describe, expect, it, vi } from "vitest";

const mockActorFindFirst = vi.hoisted(() => vi.fn());

vi.mock("@/lib/prisma", () => ({
  prisma: {
    actor: { findFirst: mockActorFindFirst },
  },
}));

import {
  chooseTenantProviderActor,
  findTenantProviderActor,
} from "@/lib/identity/tenant-provider-actor";

const TENANT_ID = "11111111-1111-4111-8111-111111111111";
const older = new Date("2026-01-01T00:00:00.000Z");
const newer = new Date("2026-06-01T00:00:00.000Z");

describe("chooseTenantProviderActor", () => {
  it("picks the oldest provider even when a newer row is linked", () => {
    const chosen = chooseTenantProviderActor([
      {
        id: "linked-newer",
        createdAt: newer,
      },
      {
        id: "unlinked-older",
        createdAt: older,
      },
    ]);

    expect(chosen?.id).toBe("unlinked-older");
  });

  it("tie-breaks same-age rows by id so producers stay stable", () => {
    const chosen = chooseTenantProviderActor([
      { id: "actor-b", createdAt: older },
      { id: "actor-a", createdAt: older },
    ]);

    expect(chosen?.id).toBe("actor-a");
  });

  it("returns null when the tenant has no provider actor", () => {
    expect(chooseTenantProviderActor([])).toBeNull();
  });
});

describe("findTenantProviderActor", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockActorFindFirst.mockResolvedValue(null);
  });

  it("loads only that tenant's provider actors, oldest first", async () => {
    await findTenantProviderActor(TENANT_ID);

    expect(mockActorFindFirst).toHaveBeenCalledWith({
      where: { tenantId: TENANT_ID, kind: "provider" },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      select: {
        id: true,
        phoneE164: true,
        email: true,
        firstName: true,
        lastName: true,
        createdAt: true,
      },
    });
  });

  it("does not query a second tenant when resolving the first", async () => {
    const otherTenant = "99999999-9999-4999-8999-999999999999";
    mockActorFindFirst.mockResolvedValue({
      id: "actor-owner",
      phoneE164: "+15555550002",
      email: null,
      firstName: null,
      lastName: null,
      createdAt: older,
    });

    await findTenantProviderActor(TENANT_ID);

    const where = mockActorFindFirst.mock.calls[0]?.[0]?.where as {
      tenantId: string;
    };
    expect(where.tenantId).toBe(TENANT_ID);
    expect(where.tenantId).not.toBe(otherTenant);
    expect(mockActorFindFirst).toHaveBeenCalledTimes(1);
  });
});
