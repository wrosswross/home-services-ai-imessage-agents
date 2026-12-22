import { describe, it, expect, vi, beforeEach } from "vitest";

const mockActorFindFirst = vi.fn();
const mockMemoryCreate = vi.fn();
const mockLoggerWarn = vi.fn();

vi.mock("@/lib/context", () => ({
  requireCtx: vi.fn(() => ({
    tenantId: "tenant-A",
    conversationId: "conv-42",
    mode: "provider_dm",
    channel: "sms",
    actorId: "actor-1",
    role: "provider",
    participants: [],
    scopedToProviderProfileId: null,
  })),
}));

vi.mock("@/lib/provider/provider-data", () => ({
  lookupCustomer: vi.fn().mockResolvedValue([
    {
      userId: "user-99",
      firstName: "Alice",
      lastName: "Smith",
      city: "Portland",
      state: "OR",
      phone: "+15551234567",
    },
  ]),
}));

vi.mock("@/lib/provider/public-write", () => ({
  upsertClientNote: vi.fn().mockResolvedValue({ isNew: true }),
}));

vi.mock("@/lib/prisma", () => ({
  prisma: {
    actor: { findFirst: (...args: unknown[]) => mockActorFindFirst(...args) },
    customerMemoryEntry: { create: (...args: unknown[]) => mockMemoryCreate(...args) },
  },
}));

vi.mock("@/lib/logger", () => ({
  logger: {
    debug: vi.fn(),
    info: vi.fn(),
    warn: (...args: unknown[]) => mockLoggerWarn(...args),
    error: vi.fn(),
  },
}));

import { recordClientNote } from "@/lib/tools/provider/record-client-note";

const handler = (
  recordClientNote as { handler: (i: unknown, o: unknown) => Promise<string> }
).handler;

beforeEach(() => {
  vi.clearAllMocks();
  mockActorFindFirst.mockResolvedValue({ id: "actor-customer-99" });
  mockMemoryCreate.mockResolvedValue({});
});

describe("record_client_note memory integration", () => {
  it("creates a memory entry after successful note upsert", async () => {
    const result = await handler(
      { customerIdentifier: "Alice Smith", note: "Gate code: 1234" },
      null,
    );

    expect(result).toContain("saved");
    expect(mockActorFindFirst).toHaveBeenCalledWith({
      where: { linkedUserId: "user-99" },
      select: { id: true },
    });
    expect(mockMemoryCreate).toHaveBeenCalledWith({
      data: {
        tenantId: "tenant-A",
        customerActorId: "actor-customer-99",
        source: "crm_note",
        category: "logistics",
        content: "Gate code: 1234",
        sourceConversationId: "conv-42",
      },
    });
  });

  it("skips memory write when customer actor not found, tool still succeeds", async () => {
    mockActorFindFirst.mockResolvedValue(null);

    const result = await handler(
      { customerIdentifier: "Alice Smith", note: "Has a big dog" },
      null,
    );

    expect(result).toContain("saved");
    expect(mockMemoryCreate).not.toHaveBeenCalled();
  });

  it("succeeds even when memory write throws (best-effort)", async () => {
    mockMemoryCreate.mockRejectedValue(new Error("DB connection lost"));

    const result = await handler(
      { customerIdentifier: "Alice Smith", note: "Narrow driveway" },
      null,
    );

    expect(result).toContain("saved");
    expect(mockLoggerWarn).toHaveBeenCalledWith(
      "record_client_note.memory_write_failed",
      { err: "Error: DB connection lost" },
    );
  });
});
