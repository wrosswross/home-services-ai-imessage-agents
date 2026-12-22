import { beforeEach, describe, expect, it, vi } from "vitest";

const prismaMock = vi.hoisted(() => ({
  message: { create: vi.fn() },
  transportLedger: { create: vi.fn() },
  conversation: { update: vi.fn() },
  conversationEvent: { create: vi.fn() },
}));
const mockResolveTarget = vi.hoisted(() => vi.fn());
const mockProviderPhone = vi.hoisted(() => vi.fn());
const mockSendText = vi.hoisted(() => vi.fn());
const mockLoadMarker = vi.hoisted(() => vi.fn());
const mockWriteMarker = vi.hoisted(() => vi.fn());

vi.mock("@/lib/prisma", () => ({ prisma: prismaMock }));
vi.mock("@/lib/delivery/customer-provider-group", () => ({
  resolveCustomerCoordinationSmsTarget: mockResolveTarget,
  resolveProviderPhone: mockProviderPhone,
  sendTextToCustomerTarget: mockSendText,
}));
vi.mock("@/lib/delivery/direct-customer-thread", () => ({
  loadDirectThreadMarker: mockLoadMarker,
  writeDirectThreadMarker: mockWriteMarker,
}));

import { moveDirectChatToGroup } from "@/lib/delivery/move-direct-chat-to-group";

const TENANT = "5a3e0000-0000-4000-8000-000000000003";
const DIRECT = "44444444-4444-4444-8444-444444444444";
const MARKER = {
  tenantId: TENANT,
  leadId: "lead-1",
  customerActorId: "actor-1",
  customerPhoneE164: "+14045550123",
  startedAt: "2026-11-11T12:00:00.000Z",
};
const NEW_GROUP = {
  chatId: "grp-1",
  conversationId: "group-conv",
  isGroup: true,
  fromPhoneE164: "+14041000005",
  created: true,
};

beforeEach(() => {
  vi.clearAllMocks();
  mockLoadMarker.mockResolvedValue(MARKER);
  mockProviderPhone.mockResolvedValue({
    phoneE164: "+14045559999",
    actorId: "prov-actor",
    businessName: "Clearwater Pro Wash",
    ownerFirstName: "Reed",
  });
  mockResolveTarget.mockResolvedValue(NEW_GROUP);
  prismaMock.message.create.mockResolvedValue({ id: "msg-1" });
});

describe("moveDirectChatToGroup", () => {
  it.each([
    ["time_picked", "Thu 9am", "Adding Reed from Clearwater Pro Wash so you two can lock in Thu 9am."],
    ["customer_asked_for_person", null, "Adding Reed from Clearwater Pro Wash so you two can talk directly."],
    ["owner_asked", null, "Adding Reed from Clearwater Pro Wash so you two can talk directly."],
  ] as const)("%s: opens the group with the one-line handoff as its first bubble", async (trigger, timeLabel, line) => {
    const result = await moveDirectChatToGroup({ conversationId: DIRECT, trigger, timeLabel });

    expect(result).toEqual({ status: "moved", groupConversationId: "group-conv", line, ownerName: "Reed" });
    expect(mockResolveTarget).toHaveBeenCalledWith({
      tenantId: TENANT,
      customerPhoneE164: MARKER.customerPhoneE164,
      opener: line,
    });
    // The opener already went out with the group create: no second message.
    expect(mockSendText).not.toHaveBeenCalled();
    expect(prismaMock.message.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ conversationId: "group-conv", body: line, direction: "outbound" }),
      select: { id: true },
    });
    expect(prismaMock.conversationEvent.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        tenantId: TENANT,
        conversationId: "group-conv",
        customerActorId: "actor-1",
        kind: "status_change",
        metadata: expect.objectContaining({
          source: "first_reply_moved_to_group",
          trigger,
          directConversationId: DIRECT,
          groupConversationId: "group-conv",
        }),
      }),
    });
    expect(mockWriteMarker).toHaveBeenCalledWith(DIRECT, {
      ...MARKER,
      movedToGroupAt: expect.any(String),
      groupConversationId: "group-conv",
      movedBy: trigger,
    });
  });

  it("posts the line into an existing group instead of creating one", async () => {
    mockResolveTarget.mockResolvedValue({ ...NEW_GROUP, created: undefined });
    mockSendText.mockResolvedValue({ ok: true, messageSid: "sid-1" });

    const result = await moveDirectChatToGroup({ conversationId: DIRECT, trigger: "owner_asked" });

    expect(result.status).toBe("moved");
    expect(mockSendText).toHaveBeenCalledWith(
      expect.objectContaining({ chatId: "grp-1" }),
      "Adding Reed from Clearwater Pro Wash so you two can talk directly.",
      { idempotencyKey: `move-to-group:${DIRECT}:${MARKER.startedAt}` },
    );
    expect(prismaMock.transportLedger.create).toHaveBeenCalled();
  });

  it.each([
    ["Blooio refuses (e.g. Android/MMS)", { chatId: "+1", conversationId: null, isGroup: false, fromPhoneE164: "+1", fallbackReason: "group_create_failed" }, "group_create_failed"],
    ["no owner cell on file", { chatId: "+1", conversationId: null, isGroup: false, fromPhoneE164: "+1", fallbackReason: "provider_phone_missing" }, "provider_phone_missing"],
    ["no SMS route", null, "no_sms_route"],
  ])("stays one-on-one when the group can't be made: %s", async (_label, target, reason) => {
    mockResolveTarget.mockResolvedValue(target);

    const result = await moveDirectChatToGroup({ conversationId: DIRECT, trigger: "customer_asked_for_person" });

    expect(result).toEqual({ status: "group_unavailable", reason, ownerName: "Reed" });
    expect(mockWriteMarker).not.toHaveBeenCalled();
    expect(prismaMock.message.create).not.toHaveBeenCalled();
    expect(prismaMock.conversationEvent.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        conversationId: DIRECT,
        metadata: expect.objectContaining({ source: "first_reply_move_to_group_failed", reason }),
      }),
    });
  });

  it("stays one-on-one when sending into an existing group fails", async () => {
    mockResolveTarget.mockResolvedValue({ ...NEW_GROUP, created: undefined });
    mockSendText.mockResolvedValue({ ok: false, messageSid: "", error: "blooio_500" });
    const result = await moveDirectChatToGroup({ conversationId: DIRECT, trigger: "owner_asked" });
    expect(result).toMatchObject({ status: "group_unavailable", reason: "blooio_500" });
    expect(mockWriteMarker).not.toHaveBeenCalled();
  });

  it("is a no-op on a thread that was never direct", async () => {
    mockLoadMarker.mockResolvedValue(null);
    await expect(moveDirectChatToGroup({ conversationId: DIRECT, trigger: "time_picked" })).resolves.toEqual({
      status: "not_direct",
    });
    expect(mockResolveTarget).not.toHaveBeenCalled();
  });

  it("moves only once", async () => {
    mockLoadMarker.mockResolvedValue({ ...MARKER, movedToGroupAt: "t", groupConversationId: "group-conv" });
    await expect(moveDirectChatToGroup({ conversationId: DIRECT, trigger: "owner_asked" })).resolves.toMatchObject({
      status: "already_moved",
      groupConversationId: "group-conv",
    });
    expect(mockResolveTarget).not.toHaveBeenCalled();
  });
});
