import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("@/lib/inngest", () => ({
  inngest: {
    createFunction: vi.fn(
      (
        opts: { id: string },
        trigger: unknown,
        handler: (args: unknown) => unknown,
      ) => Object.assign((args: unknown) => handler(args), { opts, trigger, fn: handler }),
    ),
  },
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    actor: { findUnique: vi.fn(), create: vi.fn(), update: vi.fn() },
    crewMember: { findUnique: vi.fn(), create: vi.fn(), update: vi.fn() },
    conversation: { findMany: vi.fn(), update: vi.fn() },
    conversationParticipant: { updateMany: vi.fn() },
  },
}));

vi.mock("@/lib/logger", () => ({
  logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));

import { prisma } from "@/lib/prisma";
import { provisionCrewMember } from "@/inngest/functions/provision-crew-member";

function makeStep() {
  return { run: vi.fn(async (_name: string, fn: () => unknown) => fn()) };
}

function getHandler() {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return (provisionCrewMember as any)["fn"] as (args: {
    event: { data: Record<string, unknown> };
    step: ReturnType<typeof makeStep>;
  }) => Promise<{ status: string; reason?: string; healedConversations?: number }>;
}

const baseData = {
  providerProfileId: "tenant-1",
  phoneE164: "+15551230000",
  firstName: "Sam",
  lastName: "Crew",
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(prisma.conversation.findMany).mockResolvedValue([] as never);
});

describe("provisionCrewMember", () => {
  it("skips when phone is missing", async () => {
    const res = await getHandler()({ event: { data: { providerProfileId: "t1" } }, step: makeStep() });
    expect(res.status).toBe("skipped");
    expect(prisma.actor.create).not.toHaveBeenCalled();
  });

  it("creates a crew actor + CrewMember row for an unknown phone", async () => {
    vi.mocked(prisma.actor.findUnique).mockResolvedValue(null as never);
    vi.mocked(prisma.actor.create).mockResolvedValue({
      id: "actor-1",
      kind: "crew",
      tenantId: "tenant-1",
      firstName: "Sam",
      lastName: "Crew",
    } as never);
    vi.mocked(prisma.crewMember.findUnique).mockResolvedValue(null as never);

    const res = await getHandler()({ event: { data: baseData }, step: makeStep() });

    expect(res.status).toBe("provisioned");
    expect(prisma.actor.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ kind: "crew", phoneE164: "+15551230000", tenantId: "tenant-1" }),
      }),
    );
    expect(prisma.crewMember.create).toHaveBeenCalledWith({
      data: { actorId: "actor-1", tenantId: "tenant-1", role: "crew", scopes: [] },
    });
  });

  it("never demotes a provider phone", async () => {
    vi.mocked(prisma.actor.findUnique).mockResolvedValue({
      id: "actor-prov",
      kind: "provider",
      tenantId: "tenant-1",
      firstName: null,
      lastName: null,
    } as never);

    const res = await getHandler()({ event: { data: baseData }, step: makeStep() });

    expect(res.status).toBe("skipped");
    expect(res.reason).toBe("provider_phone");
    expect(prisma.crewMember.create).not.toHaveBeenCalled();
    expect(prisma.actor.create).not.toHaveBeenCalled();
  });

  it("adds a CrewMember row to an existing homeowner actor without changing kind", async () => {
    vi.mocked(prisma.actor.findUnique).mockResolvedValue({
      id: "actor-2",
      kind: "homeowner",
      tenantId: null,
      firstName: "Sam",
      lastName: null,
    } as never);
    vi.mocked(prisma.crewMember.findUnique).mockResolvedValue(null as never);

    await getHandler()({ event: { data: baseData }, step: makeStep() });

    // tenantId backfilled, kind left untouched (no kind in the update patch).
    expect(prisma.actor.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ tenantId: "tenant-1" }) }),
    );
    const patch = vi.mocked(prisma.actor.update).mock.calls[0]![0].data as Record<string, unknown>;
    expect(patch).not.toHaveProperty("kind");
    expect(prisma.crewMember.create).toHaveBeenCalled();
  });

  it("heals a homeowner_dm misclassification into crew_dm", async () => {
    vi.mocked(prisma.actor.findUnique).mockResolvedValue(null as never);
    vi.mocked(prisma.actor.create).mockResolvedValue({
      id: "actor-3",
      kind: "crew",
      tenantId: "tenant-1",
      firstName: "Sam",
      lastName: "Crew",
    } as never);
    vi.mocked(prisma.crewMember.findUnique).mockResolvedValue(null as never);
    vi.mocked(prisma.conversation.findMany).mockResolvedValue([{ id: "conv-1" }] as never);

    const res = await getHandler()({ event: { data: baseData }, step: makeStep() });

    expect(res.healedConversations).toBe(1);
    expect(prisma.conversation.update).toHaveBeenCalledWith({
      where: { id: "conv-1" },
      data: { mode: "crew_dm" },
    });
    expect(prisma.conversationParticipant.updateMany).toHaveBeenCalledWith({
      where: { conversationId: "conv-1", actorId: "actor-3", removedAt: null },
      data: { role: "crew" },
    });
  });
});
