import { beforeEach, describe, expect, it, vi } from "vitest";

const mockConversationFindMany = vi.hoisted(() => vi.fn());

vi.mock("@/lib/prisma", () => ({
  prisma: {
    conversation: { findMany: mockConversationFindMany },
  },
}));

import { resolveDocumentConversationIdByPhone } from "@/lib/inbox/resolve-threads";

describe("resolveDocumentConversationIdByPhone", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("prefers an active customer group over a newer homeowner DM", async () => {
    mockConversationFindMany.mockResolvedValue([
      { id: "homeowner-conversation", mode: "homeowner_dm" },
      { id: "customer-group", mode: "customer_group" },
    ]);

    await expect(
      resolveDocumentConversationIdByPhone(
        "11111111-1111-4111-8111-111111111111",
        "(404) 555-0100",
      ),
    ).resolves.toBe("customer-group");

    expect(mockConversationFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          OR: [
            { mode: "customer_group", active: true },
            { mode: "homeowner_dm" },
          ],
        }),
      }),
    );
  });

  it("falls back to the homeowner DM when no customer group exists", async () => {
    mockConversationFindMany.mockResolvedValue([
      { id: "homeowner-conversation", mode: "homeowner_dm" },
    ]);

    await expect(
      resolveDocumentConversationIdByPhone(
        "11111111-1111-4111-8111-111111111111",
        "+14045550100",
      ),
    ).resolves.toBe("homeowner-conversation");
  });
});
