import { beforeEach, describe, expect, it, vi } from "vitest";

const mockActorFindFirst = vi.hoisted(() => vi.fn());
const mockChannelEndpointFindFirst = vi.hoisted(() => vi.fn());
const mockMessageCreate = vi.hoisted(() => vi.fn());
const mockTransportLedgerCreate = vi.hoisted(() => vi.fn());
const mockConversationUpdate = vi.hoisted(() => vi.fn());
const mockEnsureProviderThread = vi.hoisted(() => vi.fn());
const mockMergeCollectedFacts = vi.hoisted(() => vi.fn());
const mockLinkOpenTask = vi.hoisted(() => vi.fn());
const mockSend = vi.hoisted(() => vi.fn());
const mockSendMedia = vi.hoisted(() => vi.fn());

vi.mock("@/lib/prisma", () => ({
  prisma: {
    actor: { findFirst: mockActorFindFirst },
    channelEndpoint: { findFirst: mockChannelEndpointFindFirst },
    message: { create: mockMessageCreate },
    transportLedger: { create: mockTransportLedgerCreate },
    conversation: { update: mockConversationUpdate },
  },
}));

vi.mock("@/lib/inbox/ensure-provider-thread", () => ({
  ensureProviderThread: mockEnsureProviderThread,
}));

vi.mock("@/lib/calendar/calendar-facts", () => ({
  mergeCollectedFacts: mockMergeCollectedFacts,
}));

vi.mock("@/lib/inbox/task-sync", () => ({
  linkOpenTaskToProviderThread: mockLinkOpenTask,
}));

vi.mock("@/lib/channels/blooio/adapter", () => ({
  blooioAdapter: {
    send: mockSend,
    sendMedia: mockSendMedia,
  },
}));

import { notifyProvider } from "@/lib/delivery/notify-provider";

describe("notifyProvider", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockActorFindFirst.mockResolvedValue({
      id: "provider-actor-1",
      phoneE164: "+15555550100",
    });
    mockEnsureProviderThread.mockResolvedValue("provider-conv-1");
    mockMergeCollectedFacts.mockResolvedValue(undefined);
    mockLinkOpenTask.mockResolvedValue(undefined);
    mockChannelEndpointFindFirst.mockResolvedValue({ address: "+15555550000" });
    mockSend.mockResolvedValue({ messageSid: "msg-text", status: "accepted" });
    mockSendMedia.mockResolvedValue({ messageSid: "msg-media", status: "accepted" });
    mockMessageCreate.mockResolvedValue({});
    mockTransportLedgerCreate.mockResolvedValue({});
    mockConversationUpdate.mockResolvedValue({});
  });

  it("uses the media send path without embedding raw image URLs in the SMS body", async () => {
    const photoUrl = "https://cdn.example.com/photo.jpg";

    const result = await notifyProvider({
      tenantId: "11111111-1111-4111-8111-111111111111",
      message: "Ada sent you a message: Photos: 1 attached",
      mediaImageUrls: [photoUrl],
    });

    expect(result).toEqual({ ok: true });
    expect(mockSend).not.toHaveBeenCalled();
    expect(mockSendMedia).toHaveBeenCalledWith({
      fromPhoneE164: "+15555550000",
      toPhoneE164: "+15555550100",
      cardImageUrls: [photoUrl],
      trailingText: "Ada sent you a message: Photos: 1 attached",
    });

    const outbound = mockMessageCreate.mock.calls[0]?.[0]?.data as {
      body: string;
      toolCalls: unknown;
    };
    expect(outbound.body).not.toContain("https://");
    expect(outbound.body).not.toContain("cdn.example.com");
    expect(outbound.toolCalls).toEqual([
      { type: "media", imageUrls: [photoUrl] },
    ]);
  });

  it("succeeds for a tenant with no dedicated endpoint when a shared switchboard exists", async () => {
    mockChannelEndpointFindFirst.mockImplementation(async (args: {
      where?: { isShared?: boolean };
    }) => {
      if (args.where?.isShared === false) return null;
      if (args.where?.isShared === true) return { address: "+14041000005" };
      return null;
    });
    mockSend.mockResolvedValue({ messageSid: "msg-shared", status: "accepted" });

    const result = await notifyProvider({
      tenantId: "11111111-1111-4111-8111-111111111111",
      message: "You have a new booking request",
    });

    expect(result).toEqual({ ok: true });
    expect(mockSend).toHaveBeenCalledWith({
      fromPhoneE164: "+14041000005",
      toPhoneE164: "+15555550100",
      body: "You have a new booking request",
    });
    expect(mockChannelEndpointFindFirst).toHaveBeenCalledTimes(2);
  });
});
