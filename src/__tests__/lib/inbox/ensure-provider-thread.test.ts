import { beforeEach, describe, expect, it, vi } from "vitest";

const mockConversationFindFirst = vi.hoisted(() => vi.fn());
const mockConversationFindUnique = vi.hoisted(() => vi.fn());
const mockConversationCreate = vi.hoisted(() => vi.fn());
const mockParticipantFindFirst = vi.hoisted(() => vi.fn());
const mockParticipantCreate = vi.hoisted(() => vi.fn());
const mockParticipantUpdate = vi.hoisted(() => vi.fn());
const mockGetSmsSenderAddress = vi.hoisted(() => vi.fn());

vi.mock("@/lib/prisma", () => ({
  prisma: {
    conversation: {
      findFirst: mockConversationFindFirst,
      findUnique: mockConversationFindUnique,
      create: mockConversationCreate,
    },
    conversationParticipant: {
      findFirst: mockParticipantFindFirst,
      create: mockParticipantCreate,
      update: mockParticipantUpdate,
    },
  },
}));

vi.mock("@/lib/delivery/sms-sender", () => ({
  getSmsSenderAddress: mockGetSmsSenderAddress,
}));

import { ensureProviderThread } from "@/lib/inbox/ensure-provider-thread";

describe("ensureProviderThread", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockConversationFindFirst.mockResolvedValue(null);
    mockConversationFindUnique.mockResolvedValue(null);
    mockConversationCreate.mockResolvedValue({ id: "conv-new" });
    mockParticipantCreate.mockResolvedValue({});
  });

  it("creates a conversation with canonical blooioSid when phone and village number resolve", async () => {
    mockGetSmsSenderAddress.mockResolvedValue("+14041000005");

    const id = await ensureProviderThread({
      tenantId: "tenant-1",
      providerActorId: "actor-1",
      providerPhoneE164: "+15555550100",
    });

    expect(id).toBe("conv-new");
    expect(mockGetSmsSenderAddress).toHaveBeenCalledWith("tenant-1");
    expect(mockConversationFindUnique).toHaveBeenCalledWith({
      where: { blooioSid: "+15555550100_+14041000005" },
      select: { id: true, active: true },
    });
    expect(mockConversationCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        tenantId: "tenant-1",
        mode: "provider_dm",
        blooioSid: "+15555550100_+14041000005",
        active: true,
      }),
      select: { id: true },
    });
  });

  it("falls back to synthetic SID when village number is unavailable", async () => {
    mockGetSmsSenderAddress.mockResolvedValue(null);

    await ensureProviderThread({
      tenantId: "tenant-1",
      providerActorId: "actor-1",
      providerPhoneE164: "+15555550100",
    });

    expect(mockConversationCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        blooioSid: "provider-dm:tenant-1:actor-1",
      }),
      select: { id: true },
    });
  });
});
