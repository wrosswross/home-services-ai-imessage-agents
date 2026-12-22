import { describe, it, expect, vi, beforeEach } from "vitest";
import type { Ctx } from "@/lib/resolver";

const mockFindFirst = vi.hoisted(() => vi.fn());
const mockFindMany = vi.hoisted(() => vi.fn());
const mockCreate = vi.hoisted(() => vi.fn());
const mockUpdateMany = vi.hoisted(() => vi.fn());
const mockCallClaude = vi.hoisted(() => vi.fn());

vi.mock("@/lib/prisma", () => ({
  prisma: {
    commitment: {
      findFirst: mockFindFirst,
      findMany: mockFindMany,
      create: mockCreate,
      updateMany: mockUpdateMany,
    },
  },
}));

vi.mock("@/lib/claude", async () => ({
  ...(await vi.importActual<typeof import("@/lib/claude")>("@/lib/claude")),
  callClaude: mockCallClaude,
}));

import { extractCommitments } from "@/lib/commitments/extract-commitments";

const TENANT = "11111111-1111-4111-8111-111111111111";
const CONV = "22222222-2222-4222-8222-222222222222";
const CUSTOMER = "33333333-3333-4333-8333-333333333333";
const OPEN_ID = "44444444-4444-4444-8444-444444444444";

const ctx = {
  tenantId: TENANT,
  conversationId: CONV,
  actorId: CUSTOMER,
  mode: "homeowner_dm",
  channel: "sms",
  role: "ai",
  participants: [],
  scopedToProviderProfileId: null,
} as unknown as Ctx;

const baseInput = {
  tenantId: TENANT,
  conversationId: CONV,
  customerActorId: CUSTOMER,
  sourceMessageId: "55555555-5555-4555-8555-555555555555",
  madeBy: "village" as const,
  outboundText: "We'll send a calendar invite once your time is confirmed.",
};

beforeEach(() => {
  vi.clearAllMocks();
  mockFindFirst.mockResolvedValue(null);
  mockFindMany.mockResolvedValue([]);
  mockCreate.mockResolvedValue({ id: "new-1" });
  mockUpdateMany.mockResolvedValue({ count: 1 });
});

describe("extractCommitments", () => {
  it("creates commitments from valid classifier output", async () => {
    mockCallClaude.mockResolvedValue({
      content: JSON.stringify({
        newCommitments: [
          { content: "Village will send a calendar invite once confirmed", dueAtIso: null },
        ],
        fulfilledIds: [],
      }),
    });

    const result = await extractCommitments(baseInput, ctx);

    expect(result).toEqual({ created: 1, fulfilled: 0 });
    const data = mockCreate.mock.calls[0]![0].data;
    expect(data.madeBy).toBe("village");
    expect(data.customerActorId).toBe(CUSTOMER);
  });

  it("marks open commitments fulfilled, ignoring unknown ids", async () => {
    mockFindMany.mockResolvedValue([{ id: OPEN_ID, content: "Send calendar invite" }]);
    mockCallClaude.mockResolvedValue({
      content: JSON.stringify({
        newCommitments: [],
        fulfilledIds: [OPEN_ID, "99999999-9999-4999-8999-999999999999"],
      }),
    });

    const result = await extractCommitments(baseInput, ctx);

    expect(result).toEqual({ created: 0, fulfilled: 1 });
    expect(mockUpdateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ id: { in: [OPEN_ID] } }),
      }),
    );
  });

  it("fails closed on malformed classifier output", async () => {
    mockCallClaude.mockResolvedValue({ content: "not json" });

    const result = await extractCommitments(baseInput, ctx);

    expect(result).toEqual({ created: 0, fulfilled: 0 });
    expect(mockCreate).not.toHaveBeenCalled();
  });

  it("skips extraction when the source message was already processed", async () => {
    mockFindFirst.mockResolvedValue({ id: "existing" });

    const result = await extractCommitments(baseInput, ctx);

    expect(result).toEqual({ created: 0, fulfilled: 0 });
    expect(mockCallClaude).not.toHaveBeenCalled();
  });

  it("drops invalid due dates but keeps the commitment", async () => {
    mockCallClaude.mockResolvedValue({
      content: JSON.stringify({
        newCommitments: [{ content: "Village will follow up tomorrow", dueAtIso: "not-a-date" }],
        fulfilledIds: [],
      }),
    });

    const result = await extractCommitments(baseInput, ctx);

    expect(result.created).toBe(1);
    expect(mockCreate.mock.calls[0]![0].data.dueAt).toBeNull();
  });
});
