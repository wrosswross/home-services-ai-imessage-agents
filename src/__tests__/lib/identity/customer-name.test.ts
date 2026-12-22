import { beforeEach, describe, expect, it, vi } from "vitest";

const mockActorFindUnique = vi.hoisted(() => vi.fn());
const mockQueryRaw = vi.hoisted(() => vi.fn());

vi.mock("@/lib/prisma", () => ({
  prisma: {
    actor: { findUnique: mockActorFindUnique },
    $queryRaw: mockQueryRaw,
  },
}));

import {
  resolveTenantCustomerName,
  resolveTenantCustomerNameByPhone,
  splitCustomerDisplayName,
} from "@/lib/identity/customer-name";

beforeEach(() => {
  vi.clearAllMocks();
});

describe("customer identity names", () => {
  it("prefers the comms actor name without querying CRM", async () => {
    mockActorFindUnique.mockResolvedValue({
      firstName: "Charles",
      lastName: "Reyes",
      phoneE164: "+14041000002",
      email: null,
    });

    await expect(
      resolveTenantCustomerName({
        tenantId: "tenant-1",
        actorId: "actor-1",
      }),
    ).resolves.toBe("Charles Reyes");
    expect(mockQueryRaw).not.toHaveBeenCalled();
  });

  it("falls back to the tenant CRM when the actor is phone-only", async () => {
    mockActorFindUnique.mockResolvedValue({
      firstName: null,
      lastName: null,
      phoneE164: "+14041000002",
      email: null,
    });
    mockQueryRaw.mockResolvedValue([{ name: "Charles Reyes" }]);

    await expect(
      resolveTenantCustomerName({
        tenantId: "tenant-1",
        actorId: "actor-1",
      }),
    ).resolves.toBe("Charles Reyes");
  });

  it("resolves and splits a CRM name for new group actors", async () => {
    mockQueryRaw.mockResolvedValue([{ name: "Charles Reyes" }]);

    const name = await resolveTenantCustomerNameByPhone({
      tenantId: "tenant-1",
      phoneE164: "+14041000002",
    });

    expect(name).toBe("Charles Reyes");
    expect(splitCustomerDisplayName(name)).toEqual({
      firstName: "Charles",
      lastName: "Reyes",
    });
  });
});
