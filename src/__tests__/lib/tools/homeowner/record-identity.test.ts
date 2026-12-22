import { describe, it, expect, vi, beforeEach } from "vitest";

const mockUpdate = vi.hoisted(() => vi.fn().mockResolvedValue({}));
const mockWriteBackCustomerEmail = vi.hoisted(() => vi.fn().mockResolvedValue(undefined));

vi.mock("@/lib/prisma", () => ({
  prisma: { actor: { update: mockUpdate } },
}));

vi.mock("@/lib/provider/write-back-customer-email", () => ({
  writeBackCustomerEmail: mockWriteBackCustomerEmail,
}));

vi.mock("@/lib/context", () => ({
  requireCtx: vi.fn().mockReturnValue({
    actorId: "actor-1", conversationId: "conv-1", tenantId: "t-1",
    mode: "homeowner_dm", channel: "sms", role: "homeowner",
    participants: [], scopedToProviderProfileId: null,
  }),
  ctxStore: { run: vi.fn((_, fn) => fn()) },
}));

import { recordIdentity } from "@/lib/tools/homeowner/record-identity";

const callHandler = (input: {
  firstName?: string;
  lastName?: string;
  zip?: string;
  email?: string;
}) => (recordIdentity.handler as (i: unknown, o: unknown) => Promise<unknown>)(input, {});

beforeEach(() => vi.clearAllMocks());

describe("recordIdentity", () => {
  it("updates only the fields that were provided", async () => {
    await callHandler({ firstName: "Mary", zip: "30301" });

    expect(mockUpdate).toHaveBeenCalledOnce();
    const data = mockUpdate.mock.calls[0]![0].data;
    expect(data.firstName).toBe("Mary");
    expect(data.zip).toBe("30301");
    expect(data.lastName).toBeUndefined();
  });

  it("returns 'nothing to update' when no fields are provided", async () => {
    const result = await callHandler({});
    expect(result).toBe("nothing to update");
    expect(mockUpdate).not.toHaveBeenCalled();
  });

  it("updates only lastName when only lastName is provided", async () => {
    await callHandler({ lastName: "Chen" });
    const data = mockUpdate.mock.calls[0]![0].data;
    expect(data.lastName).toBe("Chen");
    expect(data.firstName).toBeUndefined();
    expect(data.zip).toBeUndefined();
  });

  it("saves an email the customer gave for a receipt", async () => {
    await callHandler({ email: "Karen@Example.com" });
    expect(mockUpdate).toHaveBeenCalledOnce();
    expect(mockUpdate.mock.calls[0]![0].data.email).toBe("karen@example.com");
    expect(mockWriteBackCustomerEmail).toHaveBeenCalledWith({
      tenantId: "t-1",
      email: "karen@example.com",
      actorId: "actor-1",
    });
  });
});
