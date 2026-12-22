import { beforeEach, describe, expect, it, vi } from "vitest";

const mockActorFindFirst = vi.hoisted(() => vi.fn());
const mockQueryRaw = vi.hoisted(() => vi.fn());
const mockParticipantFindMany = vi.hoisted(() => vi.fn());
const mockParticipantUpdate = vi.hoisted(() => vi.fn());
const mockParticipantCreate = vi.hoisted(() => vi.fn());
const mockTransaction = vi.hoisted(() => vi.fn());

vi.mock("@/lib/prisma", () => ({
  prisma: {
    actor: { findFirst: mockActorFindFirst },
  },
  prismaDirect: {
    $transaction: mockTransaction,
  },
}));

import {
  chooseProviderParticipantForRead,
  chooseTenantProviderActor,
  ensureProviderParticipantForRead,
} from "@/lib/inbox/ensure-provider-participant";

const TENANT_ID = "11111111-1111-4111-8111-111111111111";
const CONV_ID = "22222222-2222-4222-8222-222222222222";
const OWNER_ID = "actor-owner";
const OTHER_ID = "actor-other";

const older = new Date("2026-01-01T00:00:00.000Z");
const newer = new Date("2026-06-01T00:00:00.000Z");
const readAt = new Date("2026-08-16T12:00:00.000Z");

type ParticipantRow = {
  id: string;
  actorId: string;
  removedAt: Date | null;
  addedAt: Date;
};

function ownerActor() {
  return {
    id: OWNER_ID,
    phoneE164: "+15555550002",
    email: null,
    firstName: null,
    lastName: null,
    createdAt: older,
  };
}

function txClient() {
  return {
    $queryRaw: mockQueryRaw,
    conversationParticipant: {
      findMany: mockParticipantFindMany,
      update: mockParticipantUpdate,
      create: mockParticipantCreate,
    },
  };
}

function serializeTransactions() {
  let queue = Promise.resolve();
  mockTransaction.mockImplementation(async (fn: (tx: ReturnType<typeof txClient>) => unknown) => {
    const prev = queue;
    let release = () => {};
    queue = new Promise<void>((resolve) => {
      release = resolve;
    });
    await prev;
    try {
      return await fn(txClient());
    } finally {
      release();
    }
  });
}

describe("chooseTenantProviderActor", () => {
  it("aligns with producers: oldest createdAt, not the linked newer row", () => {
    const chosen = chooseTenantProviderActor([
      {
        id: OTHER_ID,
        createdAt: older,
      },
      {
        id: OWNER_ID,
        createdAt: newer,
      },
    ]);

    expect(chosen?.id).toBe(OTHER_ID);
  });
});

describe("chooseProviderParticipantForRead", () => {
  it("prefers an active row over a removed owner row", () => {
    const chosen = chooseProviderParticipantForRead(
      [
        {
          id: "removed-owner",
          actorId: OWNER_ID,
          removedAt: newer,
          addedAt: older,
        },
        {
          id: "active-other",
          actorId: OTHER_ID,
          removedAt: null,
          addedAt: newer,
        },
      ],
      OWNER_ID,
    );

    expect(chosen?.id).toBe("active-other");
  });

  it("prefers the owner among active rows", () => {
    const chosen = chooseProviderParticipantForRead(
      [
        {
          id: "active-other",
          actorId: OTHER_ID,
          removedAt: null,
          addedAt: newer,
        },
        {
          id: "active-owner",
          actorId: OWNER_ID,
          removedAt: null,
          addedAt: older,
        },
      ],
      OWNER_ID,
    );

    expect(chosen?.id).toBe("active-owner");
  });

  it("un-removes the newest removed row when none are active", () => {
    const chosen = chooseProviderParticipantForRead(
      [
        {
          id: "older-removed",
          actorId: OTHER_ID,
          removedAt: older,
          addedAt: older,
        },
        {
          id: "newer-removed",
          actorId: OTHER_ID,
          removedAt: newer,
          addedAt: newer,
        },
      ],
      OWNER_ID,
    );

    expect(chosen?.id).toBe("newer-removed");
  });
});

describe("ensureProviderParticipantForRead", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockQueryRaw.mockResolvedValue([{ id: CONV_ID }]);
    mockParticipantUpdate.mockResolvedValue({});
    mockParticipantCreate.mockResolvedValue({});
    mockActorFindFirst.mockResolvedValue(ownerActor());
    serializeTransactions();
  });

  it("updates lastReadAt on the preferred active row", async () => {
    mockParticipantFindMany.mockResolvedValue([
      {
        id: "row-active",
        actorId: OWNER_ID,
        removedAt: null,
        addedAt: older,
      },
    ]);

    const result = await ensureProviderParticipantForRead({
      conversationId: CONV_ID,
      tenantId: TENANT_ID,
      lastReadAt: readAt,
    });

    expect(result).toEqual({ lastReadAt: readAt, created: false, repaired: false });
    expect(mockParticipantUpdate).toHaveBeenCalledWith({
      where: { id: "row-active" },
      data: { lastReadAt: readAt, removedAt: null },
    });
    expect(mockParticipantCreate).not.toHaveBeenCalled();
  });

  it("un-removes a soft-deleted provider row", async () => {
    mockParticipantFindMany.mockResolvedValue([
      {
        id: "row-removed",
        actorId: OWNER_ID,
        removedAt: newer,
        addedAt: older,
      },
    ]);

    const result = await ensureProviderParticipantForRead({
      conversationId: CONV_ID,
      tenantId: TENANT_ID,
      lastReadAt: readAt,
    });

    expect(result).toEqual({ lastReadAt: readAt, created: false, repaired: true });
    expect(mockParticipantUpdate).toHaveBeenCalledWith({
      where: { id: "row-removed" },
      data: { lastReadAt: readAt, removedAt: null },
    });
  });

  it("creates a provider participant for the oldest tenant actor when none exist", async () => {
    mockActorFindFirst.mockResolvedValue({
      id: OTHER_ID,
      phoneE164: "+15555550001",
      email: null,
      firstName: null,
      lastName: null,
      createdAt: older,
    });
    mockParticipantFindMany.mockResolvedValue([]);

    const result = await ensureProviderParticipantForRead({
      conversationId: CONV_ID,
      tenantId: TENANT_ID,
      lastReadAt: readAt,
    });

    expect(result).toEqual({ lastReadAt: readAt, created: true, repaired: false });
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
    expect(mockParticipantCreate).toHaveBeenCalledWith({
      data: {
        conversationId: CONV_ID,
        actorId: OTHER_ID,
        role: "provider",
        phoneE164: "+15555550001",
        lastReadAt: readAt,
      },
    });
    expect(mockParticipantUpdate).not.toHaveBeenCalled();
  });

  it("does not create a row when the tenant has no provider actor", async () => {
    mockActorFindFirst.mockResolvedValue(null);
    mockParticipantFindMany.mockResolvedValue([]);

    const result = await ensureProviderParticipantForRead({
      conversationId: CONV_ID,
      tenantId: TENANT_ID,
      lastReadAt: readAt,
    });

    expect(result).toEqual({ lastReadAt: readAt, created: false, repaired: false });
    expect(mockParticipantCreate).not.toHaveBeenCalled();
    expect(mockParticipantUpdate).not.toHaveBeenCalled();
  });

  it("does not create a row when the conversation is not in this tenant", async () => {
    mockQueryRaw.mockResolvedValue([]);

    const result = await ensureProviderParticipantForRead({
      conversationId: CONV_ID,
      tenantId: TENANT_ID,
      lastReadAt: readAt,
    });

    expect(result).toEqual({ lastReadAt: readAt, created: false, repaired: false });
    expect(mockParticipantFindMany).not.toHaveBeenCalled();
    expect(mockParticipantCreate).not.toHaveBeenCalled();
  });

  it("is idempotent: a second mark-read updates the same row", async () => {
    const rows: ParticipantRow[] = [];
    mockParticipantFindMany.mockImplementation(async () => [...rows]);
    mockParticipantCreate.mockImplementation(async (args: { data: { actorId: string } }) => {
      const created = {
        id: "row-created",
        actorId: args.data.actorId,
        removedAt: null,
        addedAt: readAt,
      };
      rows.push(created);
      return created;
    });

    const first = await ensureProviderParticipantForRead({
      conversationId: CONV_ID,
      tenantId: TENANT_ID,
      lastReadAt: readAt,
    });
    const secondReadAt = new Date("2026-08-16T12:01:00.000Z");
    const second = await ensureProviderParticipantForRead({
      conversationId: CONV_ID,
      tenantId: TENANT_ID,
      lastReadAt: secondReadAt,
    });

    expect(first).toEqual({ lastReadAt: readAt, created: true, repaired: false });
    expect(second).toEqual({ lastReadAt: secondReadAt, created: false, repaired: false });
    expect(mockParticipantCreate).toHaveBeenCalledTimes(1);
    expect(mockParticipantUpdate).toHaveBeenCalledWith({
      where: { id: "row-created" },
      data: { lastReadAt: secondReadAt, removedAt: null },
    });
  });

  it("rechecks under the lock so concurrent mark-reads create only one row", async () => {
    const rows: ParticipantRow[] = [];
    mockParticipantFindMany.mockImplementation(async () => [...rows]);
    mockParticipantCreate.mockImplementation(async (args: { data: { actorId: string } }) => {
      const created = {
        id: "row-created",
        actorId: args.data.actorId,
        removedAt: null,
        addedAt: readAt,
      };
      rows.push(created);
      return created;
    });

    const [first, second] = await Promise.all([
      ensureProviderParticipantForRead({
        conversationId: CONV_ID,
        tenantId: TENANT_ID,
        lastReadAt: readAt,
      }),
      ensureProviderParticipantForRead({
        conversationId: CONV_ID,
        tenantId: TENANT_ID,
        lastReadAt: new Date("2026-08-16T12:01:00.000Z"),
      }),
    ]);

    expect(mockParticipantCreate).toHaveBeenCalledTimes(1);
    expect([first.created, second.created].filter(Boolean)).toHaveLength(1);
    expect(rows).toHaveLength(1);
  });

  it("propagates update errors instead of inserting a second row", async () => {
    mockParticipantFindMany.mockResolvedValue([
      {
        id: "row-active",
        actorId: OWNER_ID,
        removedAt: null,
        addedAt: older,
      },
    ]);
    mockParticipantUpdate.mockRejectedValue(new Error("update failed"));

    await expect(
      ensureProviderParticipantForRead({
        conversationId: CONV_ID,
        tenantId: TENANT_ID,
        lastReadAt: readAt,
      }),
    ).rejects.toThrow("update failed");
    expect(mockParticipantCreate).not.toHaveBeenCalled();
  });

  it("propagates create errors so the caller can retry", async () => {
    mockParticipantFindMany.mockResolvedValue([]);
    mockParticipantCreate.mockRejectedValue(new Error("create failed"));

    await expect(
      ensureProviderParticipantForRead({
        conversationId: CONV_ID,
        tenantId: TENANT_ID,
        lastReadAt: readAt,
      }),
    ).rejects.toThrow("create failed");
  });
});
