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
    actor: { findUnique: vi.fn() },
    crewMember: { findUnique: vi.fn(), update: vi.fn() },
  },
}));

vi.mock("@/lib/logger", () => ({
  logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));

import { prisma } from "@/lib/prisma";
import { provisionCrewRevoke } from "@/inngest/functions/provision-crew-revoke";

function makeStep() {
  return { run: vi.fn(async (_name: string, fn: () => unknown) => fn()) };
}

function getHandler() {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return (provisionCrewRevoke as any)["fn"] as (args: {
    event: { data: Record<string, unknown> };
    step: ReturnType<typeof makeStep>;
  }) => Promise<{ status: string; reason?: string; actorId?: string | null }>;
}

const baseData = {
  providerProfileId: "tenant-1",
  phoneE164: "+15551230000",
};

beforeEach(() => {
  vi.clearAllMocks();
});

describe("provisionCrewRevoke", () => {
  it("skips when phone is missing", async () => {
    const res = await getHandler()({
      event: { data: { providerProfileId: "t1" } },
      step: makeStep(),
    });
    expect(res.status).toBe("skipped");
    expect(prisma.actor.findUnique).not.toHaveBeenCalled();
  });

  it("no-ops when no actor exists for the phone", async () => {
    vi.mocked(prisma.actor.findUnique).mockResolvedValue(null as never);

    const res = await getHandler()({ event: { data: baseData }, step: makeStep() });

    expect(res.status).toBe("noop_no_actor");
    expect(prisma.crewMember.update).not.toHaveBeenCalled();
  });

  it("no-ops when no CrewMember row exists for the tenant", async () => {
    vi.mocked(prisma.actor.findUnique).mockResolvedValue({ id: "actor-1" } as never);
    vi.mocked(prisma.crewMember.findUnique).mockResolvedValue(null as never);

    const res = await getHandler()({ event: { data: baseData }, step: makeStep() });

    expect(res.status).toBe("noop_no_membership");
    expect(prisma.crewMember.update).not.toHaveBeenCalled();
  });

  it("is idempotent when already revoked", async () => {
    vi.mocked(prisma.actor.findUnique).mockResolvedValue({ id: "actor-1" } as never);
    vi.mocked(prisma.crewMember.findUnique).mockResolvedValue({
      id: "cm-1",
      revokedAt: new Date("2026-01-01"),
    } as never);

    const res = await getHandler()({ event: { data: baseData }, step: makeStep() });

    expect(res.status).toBe("already_revoked");
    expect(prisma.crewMember.update).not.toHaveBeenCalled();
  });

  it("sets revokedAt for an active crew membership", async () => {
    vi.mocked(prisma.actor.findUnique).mockResolvedValue({ id: "actor-1" } as never);
    vi.mocked(prisma.crewMember.findUnique).mockResolvedValue({
      id: "cm-1",
      revokedAt: null,
    } as never);

    const res = await getHandler()({ event: { data: baseData }, step: makeStep() });

    expect(res.status).toBe("revoked");
    expect(prisma.crewMember.update).toHaveBeenCalledWith({
      where: { id: "cm-1" },
      data: { revokedAt: expect.any(Date) },
    });
  });

  it("looks up the actor by phoneE164 from the event", async () => {
    vi.mocked(prisma.actor.findUnique).mockResolvedValue(null as never);

    await getHandler()({ event: { data: baseData }, step: makeStep() });

    expect(prisma.actor.findUnique).toHaveBeenCalledWith({
      where: { phoneE164: baseData.phoneE164 },
      select: { id: true },
    });
  });
});
