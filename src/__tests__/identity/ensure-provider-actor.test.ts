import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("@/lib/prisma", () => ({
  prisma: {
    actor: {
      findFirst: vi.fn(),
      findUnique: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
    },
    conversation: { create: vi.fn() },
    conversationParticipant: { create: vi.fn() },
    $queryRaw: vi.fn(),
  },
}));

vi.mock("@/lib/logger", () => ({
  logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));

vi.mock("@/lib/claude", () => ({ callClaude: vi.fn(), CLAUDE_HAIKU: "haiku" }));

import { prisma } from "@/lib/prisma";
import {
  ensureProviderActorForTenant,
  ensureTenantProviderActor,
} from "@/lib/identity/ensure-provider-actor";
import { createAppSession } from "@/lib/assistant/sessions";

const actor = prisma.actor as unknown as {
  findFirst: ReturnType<typeof vi.fn>;
  findUnique: ReturnType<typeof vi.fn>;
  create: ReturnType<typeof vi.fn>;
  update: ReturnType<typeof vi.fn>;
};
const queryRaw = prisma.$queryRaw as unknown as ReturnType<typeof vi.fn>;

const owner = {
  tenantId: "tenant-1",
  ownerEmail: "caroline@example.com",
  ownerPhone: "+18605550123",
  ownerFirstName: "Caroline",
  ownerLastName: "Ma",
  ownerUserId: "user-1",
};

beforeEach(() => {
  vi.clearAllMocks();
  actor.findFirst.mockResolvedValue(null);
  actor.findUnique.mockResolvedValue(null);
  actor.create.mockResolvedValue({ id: "new-actor" });
});

describe("ensureTenantProviderActor", () => {
  it("returns the tenant's existing provider actor", async () => {
    actor.findFirst.mockResolvedValue({
      id: "prov-1",
      email: "caroline@example.com",
      firstName: "Caroline",
      lastName: "Ma",
      linkedUserId: "user-1",
    });
    expect(await ensureTenantProviderActor(owner)).toBe("prov-1");
    expect(actor.create).not.toHaveBeenCalled();
    expect(actor.update).not.toHaveBeenCalled();
  });

  it("promotes the homeowner actor that already holds the provider's phone", async () => {
    actor.findUnique.mockImplementation(
      async ({ where }: { where: { phoneE164?: string } }) =>
        where.phoneE164 ? { id: "homeowner-1" } : null,
    );
    expect(await ensureTenantProviderActor(owner)).toBe("homeowner-1");
    expect(actor.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: "homeowner-1" },
        data: expect.objectContaining({
          kind: "provider",
          tenantId: "tenant-1",
        }),
      }),
    );
    expect(actor.create).not.toHaveBeenCalled();
  });

  it("does not take an email another actor holds when promoting by phone", async () => {
    actor.findUnique.mockImplementation(
      async ({ where }: { where: { phoneE164?: string } }) =>
        where.phoneE164 ? { id: "homeowner-1" } : { id: "someone-else" },
    );
    await ensureTenantProviderActor(owner);
    const data = actor.update.mock.calls[0]![0].data as Record<string, unknown>;
    expect(data.email).toBeUndefined();
  });

  it("creates a provider actor when nobody holds the phone or email", async () => {
    expect(await ensureTenantProviderActor(owner)).toBe("new-actor");
    expect(actor.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          kind: "provider",
          tenantId: "tenant-1",
          phoneE164: "+18605550123",
        }),
      }),
    );
  });
});

describe("ensureProviderActorForTenant", () => {
  it("returns null for a tenant with no provider profile", async () => {
    queryRaw.mockResolvedValue([]);
    expect(await ensureProviderActorForTenant("missing")).toBeNull();
  });

  it("reads the owner from the Village tables and ensures the actor", async () => {
    queryRaw.mockResolvedValue([
      {
        owner_user_id: "user-1",
        owner_email: "caroline@example.com",
        owner_phone: "+18605550123",
        owner_first_name: "Caroline",
        owner_last_name: "Ma",
      },
    ]);
    expect(await ensureProviderActorForTenant("tenant-1")).toBe("new-actor");
  });
});

describe("createAppSession", () => {
  it("heals a tenant whose provisioning never made the provider actor", async () => {
    queryRaw.mockResolvedValue([
      {
        owner_user_id: "user-1",
        owner_email: "caroline@example.com",
        owner_phone: "+18605550123",
        owner_first_name: "Caroline",
        owner_last_name: "Ma",
      },
    ]);
    (prisma.conversation.create as ReturnType<typeof vi.fn>).mockResolvedValue({
      id: "conv-1",
    });

    expect(await createAppSession("tenant-1")).toEqual({ id: "conv-1" });
    expect(prisma.conversationParticipant.create).toHaveBeenCalledWith({
      data: {
        conversationId: "conv-1",
        actorId: "new-actor",
        role: "provider",
      },
    });
  });
});
