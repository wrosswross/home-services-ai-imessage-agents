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
    actor: { findFirst: vi.fn(), update: vi.fn() },
  },
}));

vi.mock("@/lib/logger", () => ({
  logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn(), debug: vi.fn() },
}));

import { prisma } from "@/lib/prisma";
import { syncProviderIdentity } from "@/inngest/functions/sync-provider-identity";

function makeStep() {
  return { run: vi.fn(async (_name: string, fn: () => unknown) => fn()) };
}

function getHandler() {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return (syncProviderIdentity as any)["fn"] as (args: {
    event: { data: Record<string, unknown> };
    step: ReturnType<typeof makeStep>;
  }) => Promise<{ status: string }>;
}

const baseData = {
  providerProfileId: "tenant-1",
  ownerUserId: "user-1",
  ownerFirstName: "Avery",
  ownerLastName: "Hollis",
  businessName: "Avery's Landscaping",
};

beforeEach(() => {
  vi.clearAllMocks();
});

describe("syncProviderIdentity", () => {
  it("updates the provider actor's firstName/lastName when they changed", async () => {
    vi.mocked(prisma.actor.findFirst).mockResolvedValue({
      id: "actor-1",
      firstName: "Old",
      lastName: "Name",
      linkedUserId: "user-1",
    } as never);

    const handler = getHandler();
    const result = await handler({ event: { data: baseData }, step: makeStep() });

    expect(result).toMatchObject({ status: "updated", actorId: "actor-1" });
    expect(prisma.actor.update).toHaveBeenCalledWith({
      where: { id: "actor-1" },
      data: { firstName: "Avery", lastName: "Hollis" },
    });
  });

  it("backfills linkedUserId when the actor doesn't have one yet", async () => {
    vi.mocked(prisma.actor.findFirst).mockResolvedValue({
      id: "actor-1",
      firstName: "Avery",
      lastName: "Hollis",
      linkedUserId: null,
    } as never);

    const handler = getHandler();
    await handler({ event: { data: baseData }, step: makeStep() });

    expect(prisma.actor.update).toHaveBeenCalledWith({
      where: { id: "actor-1" },
      data: { linkedUserId: "user-1" },
    });
  });

  it("is a no-op when nothing has actually changed", async () => {
    vi.mocked(prisma.actor.findFirst).mockResolvedValue({
      id: "actor-1",
      firstName: "Avery",
      lastName: "Hollis",
      linkedUserId: "user-1",
    } as never);

    const handler = getHandler();
    const result = await handler({ event: { data: baseData }, step: makeStep() });

    expect(result).toEqual({ status: "unchanged", actorId: "actor-1" });
    expect(prisma.actor.update).not.toHaveBeenCalled();
  });

  it("skips when there is no provider actor yet for this tenant", async () => {
    vi.mocked(prisma.actor.findFirst).mockResolvedValue(null as never);

    const handler = getHandler();
    const result = await handler({ event: { data: baseData }, step: makeStep() });

    expect(result).toEqual({ status: "skipped_no_actor" });
    expect(prisma.actor.update).not.toHaveBeenCalled();
  });

  it("skips when providerProfileId is missing from the event", async () => {
    const handler = getHandler();
    const result = await handler({
      event: { data: { ...baseData, providerProfileId: "" } },
      step: makeStep(),
    });

    expect(result).toEqual({ status: "skipped", reason: "missing_tenant" });
    expect(prisma.actor.findFirst).not.toHaveBeenCalled();
  });
});
