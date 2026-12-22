import { describe, it, expect, vi, beforeEach } from "vitest";

const mockFindFirst = vi.hoisted(() => vi.fn());
const mockFindMany = vi.hoisted(() => vi.fn());

vi.mock("@/lib/prisma", () => ({
  prisma: {
    conversation: { findFirst: mockFindFirst },
    message: { findMany: mockFindMany },
  },
}));

vi.mock("@/lib/logger", () => ({
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn() },
}));

import { buildSiblingChannelBridge } from "@/lib/context/sibling-channel-bridge";

beforeEach(() => {
  vi.clearAllMocks();
});

describe("buildSiblingChannelBridge", () => {
  it("returns null for email channel (no sms/app sibling pair)", async () => {
    const result = await buildSiblingChannelBridge({
      tenantId: "t1",
      providerActorId: "p1",
      currentConversationId: "c1",
      currentChannel: "email",
    });
    expect(result).toBeNull();
    expect(mockFindFirst).not.toHaveBeenCalled();
  });

  it("loads recent sibling app messages when current channel is sms", async () => {
    mockFindFirst.mockResolvedValue({ id: "conv-app" });
    mockFindMany.mockResolvedValue([
      { direction: "outbound", body: "Logged the expense." },
      { direction: "inbound", body: "Log $40 for gas" },
    ]);

    const result = await buildSiblingChannelBridge({
      tenantId: "t1",
      providerActorId: "p1",
      currentConversationId: "conv-sms",
      currentChannel: "sms",
    });

    expect(mockFindFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          primaryChannel: "app",
          mode: "provider_dm",
          id: { not: "conv-sms" },
        }),
      }),
    );
    expect(result).toContain("in-app Village chat");
    expect(result).toContain("Provider: Log $40 for gas");
    expect(result).toContain("Village: Logged the expense.");
  });

  it("returns null when sibling has no messages", async () => {
    mockFindFirst.mockResolvedValue({ id: "conv-app" });
    mockFindMany.mockResolvedValue([]);

    const result = await buildSiblingChannelBridge({
      tenantId: "t1",
      providerActorId: "p1",
      currentConversationId: "conv-sms",
      currentChannel: "sms",
    });

    expect(result).toBeNull();
  });
});
